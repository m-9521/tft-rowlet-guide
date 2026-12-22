"""TFT 逐玩家 SABCD 评分 CLI。

用法：
  python tft_scorer.py --match sample_postmatch.json --mode postmatch [--weights config.json] [--out result.json]
  python tft_scorer.py --match sample_realtime.json --mode realtime  [--weights config.json] [--out result.json]
"""
from __future__ import annotations

import argparse
import json
import os
import sys

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

import postmatch
import realtime
from scoring_core import build_scores, grade_for_score, load_json


def write_json(path: str, obj) -> None:
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, indent=2)


def print_table(rows):
    headers = ["player", "place", "composite", "grade"]
    dim_keys = []
    for r in rows:
        for k in r["dimensions"]:
            if k not in dim_keys:
                dim_keys.append(k)
    headers += dim_keys
    widths = [max(len(str(h)), 14) for h in headers]
    line = "  ".join(str(h).ljust(w) for h, w in zip(headers, widths))
    print(line)
    print("-" * len(line))
    for r in rows:
        cells = [r["player"], str(r["placement"] if r["placement"] is not None else "-"),
                 f"{r['composite']:.4f}", r["grade"]]
        for k in dim_keys:
            d = r["dimensions"].get(k, {})
            cells.append("-" if d.get("score") is None else f"{d['score']:.3f}")
        print("  ".join(str(c).ljust(w) for c, w in zip(cells, widths)))


def main() -> int:
    here = os.path.dirname(os.path.abspath(__file__))
    ap = argparse.ArgumentParser(description="TFT 逐玩家 SABCD 评分（官方赛后 / Overwolf 实时）")
    ap.add_argument("--match", required=True, help="输入对局 JSON（模式决定 schema）")
    ap.add_argument("--mode", choices=["postmatch", "realtime"], default="postmatch")
    ap.add_argument("--weights", default=os.path.join(here, "config.json"), help="评分配置 JSON")
    ap.add_argument("--out", default=os.path.join(os.getcwd(), "score_result.json"), help="结果 JSON 路径")
    args = ap.parse_args()

    config = load_json(args.weights)
    doc = load_json(args.match)
    grading = config.get("grading", {})
    result = {"mode": args.mode, "source": os.path.abspath(args.match),
              "config": os.path.abspath(args.weights)}

    if args.mode == "postmatch":
        ext = postmatch.extract(doc)
        scored = build_scores(ext["raw_metrics"], config["postmatch"]["dimensions"], config)
        rows = []
        for meta, p in zip(ext["players"], scored["players"]):
            row = {"player": meta["label"], "puuid": meta["puuid"], "index": meta["index"],
                   "placement": meta["placement"], "composite": p["composite"],
                   "grade": p["grade"], "dimensions": p["dimensions"]}
            rows.append(row)
        rows.sort(key=lambda r: (r["placement"] if r["placement"] is not None else 99))
        result.update({
            "match_id": ext["match_id"], "tft_set_number": ext["tft_set_number"],
            "queue_id": ext["queue_id"], "game_length": ext["game_length"],
            "lobby": rows, "diagnostics": scored["diagnostics"],
            "quality_notes": ext["quality_notes"],
            "survival_fallback": ext["survival_fallback"],
        })
        print(f"模式: postmatch | 对局: {ext['match_id']} | 段位队列: {ext['queue_id']} | 配置: {args.weights}")
        print_table(rows)
        if result["quality_notes"]:
            print("\n数据质量提示:")
            for note in result["quality_notes"]:
                print("  - " + note)
    else:
        combat_cfg = config["realtime"].get("local_combat_profile", {})
        ext = realtime.extract(doc, combat_cfg)
        scored = build_scores(ext["raw_metrics"], config["realtime"]["dimensions"], config)
        rows = []
        for meta, p in zip(ext["players"], scored["players"]):
            rows.append({"player": f"{meta['summoner']}#{meta['tag_line']}",
                         "index": meta["index"], "localplayer": meta["localplayer"],
                         "pvp_rounds": meta["pvp_rounds"], "pvp_wins": meta["pvp_wins"],
                         "placement": p["dimensions"].get("result", {}).get("metrics", {})
                                       .get("final_standing", {}).get("raw"),
                         "composite": p["composite"], "grade": p["grade"],
                         "dimensions": p["dimensions"]})
        rows.sort(key=lambda r: (r["placement"] if r["placement"] is not None else 99))
        profile = ext["local_combat_profile"]
        result.update({
            "match_id": ext["match_id"], "game_length": ext["game_length"], "set": ext["set"],
            "lobby": rows, "local_combat_profile": profile,
            "diagnostics": scored["diagnostics"], "quality_notes": ext["quality_notes"],
            "policy_warning": "Riot 政策：实时动态信息/决策建议/侦察对手属不获批用途；强化数据禁第三方展示。"
                              "本结果仅限个人复盘与研究，不得在对局中展示实时评分。",
        })
        print(f"模式: realtime | 对局: {ext['match_id']} | 回合数: {ext['rounds_total']} | 配置: {args.weights}")
        print_table(rows)
        if profile:
            pg = grade_for_score(profile["profile_score"], grading)
            print(f"\n本地玩家过程指标档案（battle_stats，仅本人可得）:")
            for key, d in profile["metrics"].items():
                print(f"  {key}: raw={d['raw']} / ref={d['reference_full_score']} -> {d['score']:.3f}")
            print(f"  综合过程分: {profile['profile_score']:.4f} ({pg})  "
                  f"伤害转化=伤害÷估算金币收入({profile['gold_income_estimate']})")
        print("\n政策警示: 实时动态信息/侦察对手属 Riot 不获批用途；本模式仅限个人复盘与研究，"
              "不得在局内提供实时评分提示。")

    write_json(args.out, result)
    print(f"\n结果已写入: {os.path.abspath(args.out)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())