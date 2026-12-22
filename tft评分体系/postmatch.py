"""官方赛后 tft-match-v1 指标提取。

字段依据：tft-match-v1 ParticipantDto（见设计文档 §2/§3）。
注意：官方赛后无逐单位伤害/治疗/参团/金币获取总量，也没有 timeline 端点，
因此 LoL 三项核心指标只能替换为：对玩家伤害、淘汰人数、存活轮次。
"""
from __future__ import annotations

from typing import Any, Dict, List

STYLE_WEIGHT = {1: 1.0, 2: 2.0, 3: 3.0, 4: 4.0}


def trait_quality(traits: List[Dict[str, Any]]) -> float:
    """Σ tier_current × style权重(bronze1/silver2/gold3/prismatic4)。"""
    total = 0.0
    for t in traits or []:
        style = int(t.get("style") or 0)
        tier = int(t.get("tier_current") or 0)
        if style >= 1:
            total += tier * STYLE_WEIGHT.get(style, float(style))
    return round(total, 3)


def board_value(units: List[Dict[str, Any]]) -> float:
    """Σ 费用 × 3^(星级-1)（TFT 合成成本口径：2星=3张，3星=9张）。"""
    total = 0.0
    for u in units or []:
        cost = int(u.get("rarity", 0)) + 1
        star = int(u.get("tier", 1) or 1)
        total += cost * (3 ** (star - 1))
    return float(total)


def item_count(units: List[Dict[str, Any]]) -> int:
    total = 0
    for u in units or []:
        items = u.get("items")
        if items is None:
            items = u.get("itemNames")
        total += len(items or [])
    return total


def _all_none_or_equal(vals: List[Any]) -> bool:
    present = [v for v in vals if v is not None]
    if len(present) < 2:
        return True
    return max(present) == min(present)


def extract(match: Dict[str, Any]) -> Dict[str, Any]:
    info = match.get("info") or {}
    participants = info.get("participants") or []
    meta_players: List[Dict[str, Any]] = []
    raw: List[Dict[str, Any]] = []

    for idx, p in enumerate(participants):
        raw.append({
            "placement": p.get("placement"),
            "time_eliminated": p.get("time_eliminated"),
            "last_round": p.get("last_round"),
            "damage_to_players": p.get("total_damage_to_players"),
            "players_eliminated": p.get("players_eliminated"),
            "level": p.get("level"),
            "gold_left": p.get("gold_left"),
            "trait_quality": trait_quality(p.get("traits") or []),
            "board_value": board_value(p.get("units") or []),
            "item_count": item_count(p.get("units") or []),
            "augment_count": len(p.get("augments") or []),
        })
        puuid = str(p.get("puuid") or f"player-{idx}")
        meta_players.append({
            "index": idx,
            "puuid": puuid,
            "label": puuid[:8],
            "placement": p.get("placement"),
        })

    # 存活时长退化（全 0/缺失）时回退 last_round；两者都退化则标记，交给 scorer 剔除
    times = [r["time_eliminated"] for r in raw]
    rounds = [r["last_round"] for r in raw]
    survival_fallback = False
    if _all_none_or_equal(times) and not _all_none_or_equal(rounds):
        survival_fallback = True
        for r in raw:
            r["survival_time"] = r["last_round"]
    else:
        for r in raw:
            r["survival_time"] = (r["time_eliminated"]
                                  if r["time_eliminated"] is not None
                                  else r["last_round"])

    quality_notes: List[str] = []
    dmgs = [r["damage_to_players"] for r in raw]
    if _all_none_or_equal(dmgs):
        quality_notes.append("total_damage_to_players 全同值/缺失（已知 Set18+ 数据质量问题），"
                             "该指标将按退化剔除，权重自动重分配")
    if survival_fallback:
        quality_notes.append("time_eliminated 退化，已用 last_round 代替存活维度")

    return {
        "players": meta_players,
        "raw_metrics": raw,
        "game_length": info.get("game_length"),
        "tft_set_number": info.get("tft_set_number"),
        "queue_id": info.get("queueId"),
        "match_id": (match.get("metadata") or {}).get("match_id"),
        "quality_notes": quality_notes,
        "survival_fallback": survival_fallback,
    }