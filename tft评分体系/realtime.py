"""Overwolf GEP 实时路线指标提取（回合级过程评分）。

输入为 App 侧汇总后的 GEP 风格 JSON（字段映射见设计文档 §7）：
- players[].timeline   ← roster.player_status 时间线 + match_stats.board_players 快照
                          + match_info.round_outcome 回合胜负
- players[].battles    ← match_info.battle_stats（仅本地玩家可得，逐单位伤害/治疗/护盾/格挡）
- final_ffa_standing   ← end_game.tft_end_game_stats.statsBlock.players[].ffaStanding

政策警示：实时动态信息/侦察对手属 Riot 未获批用途，强化数据禁第三方展示；
本模块仅作个人复盘/研究设计，不得用于对局中实时提示。
"""
from __future__ import annotations

from typing import Any, Dict, List, Optional


def _sum_team0(battle: Dict[str, Any]) -> Dict[str, float]:
    """聚合本地队伍(team=0)本回合战斗数据。"""
    out = {"phy": 0.0, "mag": 0.0, "true": 0.0, "damage": 0.0,
           "healed": 0.0, "shielded": 0.0, "blocked": 0.0}
    for side in battle.get("battle_stats") or []:
        if int(side.get("team", 0)) != 0:
            continue
        for u in side.get("units") or []:
            out["phy"] += float(u.get("phy_dmg") or 0)
            out["mag"] += float(u.get("mag_dmg") or 0)
            out["true"] += float(u.get("true_dmg") or 0)
            out["damage"] += float(u.get("total_dmg") or 0)
            out["healed"] += float(u.get("healed") or 0)
            out["shielded"] += float(u.get("shielded") or 0)
            out["blocked"] += float(u.get("total_blocked") or 0)
    return out


def extract(doc: Dict[str, Any], combat_cfg: Dict[str, Any]) -> Dict[str, Any]:
    players = doc.get("players") or []
    n = len(players)
    rounds_total = max((len(p.get("timeline") or []) for p in players), default=0)
    raw: List[Dict[str, Optional[float]]] = []
    meta_players: List[Dict[str, Any]] = []
    local_profile: Optional[Dict[str, Any]] = None
    quality_notes: List[str] = []

    for idx, p in enumerate(players):
        timeline = p.get("timeline") or []
        healths = [t.get("health") for t in timeline if t.get("health") is not None]
        outcomes = [t.get("outcome") for t in timeline
                    if t.get("outcome") in ("victory", "defeat")]
        wins = sum(1 for o in outcomes if o == "victory")
        levels = [t.get("level") for t in timeline if t.get("level") is not None]
        boards = [t.get("board_value") for t in timeline if t.get("board_value") is not None]
        standing = p.get("final_ffa_standing")

        raw.append({
            "final_standing": standing,
            "avg_health": round(sum(healths) / len(healths), 2) if healths else None,
            "round_win_rate": round(wins / len(outcomes), 4) if outcomes else None,
            "max_level": max(levels) if levels else None,
            "board_value": boards[-1] if boards else None,
        })
        meta = {
            "index": idx,
            "summoner": p.get("summoner") or f"player-{idx}",
            "tag_line": p.get("tag_line") or "",
            "localplayer": bool(p.get("localplayer")),
            "pvp_rounds": len(outcomes),
            "pvp_wins": wins,
        }
        meta_players.append(meta)

        battles = p.get("battles") or []
        if battles and p.get("localplayer"):
            start_gold = float(combat_cfg.get("gold_income", {}).get("start_gold", 2))
            per_round = float(combat_cfg.get("gold_income", {}).get("base_income_per_round", 5))
            income_est = start_gold + per_round * max(rounds_total, 1)
            agg = {"damage": 0.0, "phy": 0.0, "mag": 0.0, "true": 0.0,
                   "healed": 0.0, "shielded": 0.0, "blocked": 0.0}
            per_battle: List[Dict[str, Any]] = []
            for b in battles:
                s = _sum_team0(b)
                for k in agg:
                    agg[k] += s[k]
                per_battle.append({
                    "stage": b.get("stage"),
                    "outcome": b.get("outcome"),
                    "opponent": b.get("opponent"),
                    "team0_damage": round(s["damage"], 1),
                    "team0_phys": round(s["phy"], 1),
                    "team0_mag": round(s["mag"], 1),
                    "team0_true": round(s["true"], 1),
                    "team0_healed": round(s["healed"], 1),
                    "team0_shielded": round(s["shielded"], 1),
                    "team0_blocked": round(s["blocked"], 1),
                })
            nb = len(battles)
            metrics = {
                "damage_per_round": round(agg["damage"] / nb, 2),
                "damage_conversion": round(agg["damage"] / income_est, 2),
                "healing_per_round": round(agg["healed"] / nb, 2),
                "mitigation_per_round": round((agg["shielded"] + agg["blocked"]) / nb, 2),
            }
            weights = combat_cfg.get("weights", {})
            refs = combat_cfg.get("reference_full_score", {})
            pieces = []
            detail = {}
            for key, val in metrics.items():
                ref = float(refs.get(key, 1) or 1)
                sc = max(0.0, min(1.0, val / ref))
                w = float(weights.get(key, 0.0))
                pieces.append((w, sc))
                detail[key] = {"raw": val, "reference_full_score": ref,
                               "score": round(sc, 4), "weight": w}
            wsum = sum(w for w, _ in pieces) or 1.0
            profile_score = round(sum(w * s for w, s in pieces) / wsum, 4)
            local_profile = {
                "summoner": meta["summoner"],
                "battles_captured": nb,
                "rounds_total": rounds_total,
                "gold_income_estimate": round(income_est, 1),
                "totals": {k: round(v, 1) for k, v in agg.items()},
                "metrics": detail,
                "profile_score": profile_score,
                "per_battle": per_battle,
                "notes": [
                    "伤害/治疗/护盾/格挡来自 battle_stats 逐单位字段(team=0)",
                    "damage_conversion 为近似口径：总伤害 ÷ 估算金币收入(起步2+每回合5金×回合数)，"
                    "GEP 只给存量 gold，无法还原真实支出/利息/连胜奖励",
                ],
            }
        elif battles and not p.get("localplayer"):
            quality_notes.append(f"{meta['summoner']} 携带 battle_stats 但非 localplayer，"
                                 f"battle_stats 仅本地玩家可得，已忽略")

    if local_profile is None:
        quality_notes.append("输入中没有本地玩家 battle_stats，无法计算伤害转化/治疗等过程指标")
    quality_notes.append("roster.index/rank 局内不可靠（官方注释：仅本人死亡或夺冠后准确），"
                         "final_standing 取自 end_game.ffaStanding，局中截断输入会缺该指标")

    return {
        "players": meta_players,
        "raw_metrics": raw,
        "match_id": doc.get("match_id"),
        "game_length": doc.get("game_length"),
        "set": doc.get("set"),
        "local_combat_profile": local_profile,
        "rounds_total": rounds_total,
        "quality_notes": quality_notes,
    }