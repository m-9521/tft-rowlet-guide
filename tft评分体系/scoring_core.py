"""TFT 评分核心：同局相对归一化 / 维度加权合成 / SABCD 分级。纯标准库。

设计要点：
- 所有指标先在同局参与者内横向归一化（默认 percentile），杜绝绝对阈值。
- 指标退化（全员同值，如官方 total_damage_to_players 全 0）时可整列剔除并重分配权重。
- 缺失（None）指标按玩家剔除，维度权重按剩余指标/维度重归一化，输出中保留有效权重。
"""
from __future__ import annotations

import json
from typing import Any, Dict, List, Optional, Sequence


GRADES = ["S", "A", "B", "C", "D"]


def load_json(path: str) -> Any:
    with open(path, "r", encoding="utf-8") as f:
        return json.load(f)


def percentile_scores(values: Sequence[Optional[float]],
                      higher_better: bool = True) -> List[Optional[float]]:
    """同场分位分（0..1，越大越好）。并列取平均秩；None 保持 None。"""
    present = [(i, float(v)) for i, v in enumerate(values) if v is not None]
    out: List[Optional[float]] = [None] * len(values)
    n = len(present)
    if n == 0:
        return out
    if n == 1:
        out[present[0][0]] = 0.5
        return out
    order = sorted(present, key=lambda x: x[1])
    rank_of: Dict[int, float] = {}
    i = 0
    while i < n:
        j = i
        while j + 1 < n and order[j + 1][1] == order[i][1]:
            j += 1
        avg_rank = (i + j) / 2.0
        for k in range(i, j + 1):
            rank_of[order[k][0]] = avg_rank
        i = j + 1
    for idx, _ in present:
        score = rank_of[idx] / (n - 1)
        out[idx] = score if higher_better else 1.0 - score
    return out


def minmax_scores(values: Sequence[Optional[float]],
                  higher_better: bool = True) -> List[Optional[float]]:
    """备用归一化：线性极差。全员同值给 0.5。"""
    present = [(i, float(v)) for i, v in enumerate(values) if v is not None]
    out: List[Optional[float]] = [None] * len(values)
    if not present:
        return out
    lo = min(v for _, v in present)
    hi = max(v for _, v in present)
    for i, v in present:
        if hi == lo:
            out[i] = 0.5
        else:
            s = (v - lo) / (hi - lo)
            out[i] = s if higher_better else 1.0 - s
    return out


def normalize_values(values, method: str = "percentile",
                     higher_better: bool = True) -> List[Optional[float]]:
    if method == "minmax":
        return minmax_scores(values, higher_better)
    return percentile_scores(values, higher_better)


def is_degenerate(values: Sequence[Optional[float]]) -> bool:
    present = [float(v) for v in values if v is not None]
    if len(present) < 2:
        return True
    return max(present) == min(present)


def grade_for_score(score: float, grading: Dict[str, Any]) -> str:
    thresholds = grading.get("thresholds", {})
    for name in GRADES[:-1]:
        if score >= float(thresholds.get(name, 2.0)):
            return name
    return "D"


def assign_grades(composites: Sequence[float], grading: Dict[str, Any]) -> List[str]:
    method = grading.get("method", "threshold")
    n = len(composites)
    if method == "rank_quota":
        quota = grading.get("rank_quota") or ["S", "A", "A", "B", "B", "C", "C", "D"]
        quota = (list(quota) + ["D"] * n)[:n]
        order = sorted(range(n), key=lambda i: composites[i], reverse=True)
        grades = ["D"] * n
        last_score: Optional[float] = None
        last_grade = "D"
        for pos, idx in enumerate(order):
            if last_score is not None and composites[idx] == last_score:
                grades[idx] = last_grade
            else:
                grades[idx] = quota[pos]
                last_score = composites[idx]
                last_grade = grades[idx]
        return grades
    return [grade_for_score(c, grading) for c in composites]


def build_scores(raw_metrics: List[Dict[str, Optional[float]]],
                 dimensions: List[Dict[str, Any]],
                 config: Dict[str, Any]) -> Dict[str, Any]:
    """raw_metrics: 每玩家一个 {指标key: 原始值或None}。返回逐玩家分项+总分+诊断。"""
    n = len(raw_metrics)
    method = config.get("normalization", "percentile")
    resolve = config.get("resolve_degenerate", "redistribute")

    norms: Dict[str, List[Optional[float]]] = {}
    degenerate: Dict[str, bool] = {}
    for dim in dimensions:
        for m in dim.get("metrics", []):
            key = m["key"]
            vals = [p.get(key) for p in raw_metrics]
            degenerate[key] = is_degenerate(vals)
            norms[key] = normalize_values(vals, method, m.get("higher_better", True))
            if degenerate[key] and resolve == "redistribute":
                norms[key] = [None] * n

    players_out: List[Dict[str, Any]] = []
    for i in range(n):
        total = 0.0
        total_w = 0.0
        dims_out: Dict[str, Any] = {}
        for dim in dimensions:
            dkey = dim["key"]
            dim_w = float(dim.get("weight", 0.0))
            metric_out: Dict[str, Any] = {}
            pieces = []
            for m in dim.get("metrics", []):
                key = m["key"]
                s = norms[key][i]
                mo: Dict[str, Any] = {
                    "raw": raw_metrics[i].get(key),
                    "norm": None if s is None else round(s, 4),
                    "weight": m.get("weight", 0.0),
                    "effective_weight": 0.0,
                    "flags": [],
                }
                if degenerate[key]:
                    mo["flags"].append("degenerate")
                if s is None:
                    mo["flags"].append("missing_or_excluded")
                else:
                    pieces.append((float(m.get("weight", 0.0)), s))
                metric_out[key] = mo
            wsum = sum(w for w, _ in pieces)
            if pieces and wsum > 0:
                dscore = sum(w * s for w, s in pieces) / wsum
                for key, mo in metric_out.items():
                    if mo["norm"] is not None:
                        mo["effective_weight"] = round(mo["weight"] / wsum, 4)
                dims_out[dkey] = {"score": round(dscore, 4), "eff_dim_weight": 0.0,
                                  "metrics": metric_out}
                if dim_w > 0:
                    total += dim_w * dscore
                    total_w += dim_w
            else:
                dims_out[dkey] = {"score": None, "eff_dim_weight": 0.0,
                                  "metrics": metric_out}
        for dim in dimensions:
            d = dims_out[dim["key"]]
            if d["score"] is not None and total_w > 0 and float(dim.get("weight", 0.0)) > 0:
                d["eff_dim_weight"] = round(float(dim["weight"]) / total_w, 4)
        composite = round(total / total_w, 4) if total_w > 0 else 0.5
        players_out.append({"index": i, "composite": composite, "dimensions": dims_out})

    grades = assign_grades([p["composite"] for p in players_out], config.get("grading", {}))
    for p, g in zip(players_out, grades):
        p["grade"] = g

    return {
        "players": players_out,
        "diagnostics": {
            "normalization": method,
            "resolve_degenerate": resolve,
            "degenerate_metrics": [k for k, v in degenerate.items() if v],
            "grading": config.get("grading", {}),
        },
    }