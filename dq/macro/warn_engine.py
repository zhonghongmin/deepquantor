"""指标监控预警命中引擎（AD-14，Spec §4.3）。

职责：读取 signal.macro_warn_rule 启用规则，对 market.macro_indicator 月频序列
判命中，写入 signal.macro_warn_hit 命中日志（月频批次评估，随 macro-monthly 跑批）。

铁律（D-19 / D-25）：
- 零写回：只写命中日志表，绝不写 signal.macro_signal / factors / regime /
  equity_weight / confidence，不触发 confidence_delta 与调仓；
- 待发布不判命中：序列缺数 → 跳过该规则，不兜底 0 值、不补期（N-AD14-01）；
- 判命中为纯函数（evaluate_rules），I/O 仅在 load_rules / load_series / save_hits。

规则类型（condition_json 参数化，改阈值不改代码）：
- threshold  阈值突破：{"or": [{"op": "<"|">"|"<="|">=", "value": x}, ...]}（任一命中）
- streak     连续期：  {"op": ">=", "value": x, "n": k}（最近 k 期全部满足）
- flip       符号翻转：{}（最近两期由负转正 / 由正转负）
- cum_change 连续变化：{"n": k, "pct": p}（最近 k 期逐期上行且累计涨幅 > p）
- decline    连续回落：{"n": k}（最近 k 期逐期回落）
"""
from __future__ import annotations

import json
from dataclasses import dataclass

_LEVEL_TXT = {"warn": "预警", "info": "提示", "ref": "参考"}
_OPS = {
    "<": lambda a, b: a < b,
    ">": lambda a, b: a > b,
    "<=": lambda a, b: a <= b,
    ">=": lambda a, b: a >= b,
}


@dataclass(frozen=True)
class WarnRule:
    """预警规则（来自 signal.macro_warn_rule）。"""

    rule_code: str
    indicator: str
    rule_type: str
    condition: dict
    level: str  # warn / info / ref


@dataclass(frozen=True)
class WarnHit:
    """命中记录（写入 signal.macro_warn_hit）。"""

    rule_code: str
    period: str
    indicator: str
    detail: str
    level: str


def _fmt(v: float) -> str:
    return f"{v:g}"


def evaluate_rules(rules: list[WarnRule], series_map: dict[str, list[tuple[str, float]]]) -> list[WarnHit]:
    """纯函数：规则 × 指标序列（升序 (period, value)）→ 命中列表。

    缺数 / 待发布 → 不判命中（不补零、不填前值、不外推，N-AD14-01）；
    期数不足按实际期处理，不足即不命中，不做部分期判定。
    """
    hits: list[WarnHit] = []
    for r in rules:
        s = series_map.get(r.indicator) or []
        vals = [v for _, v in s if v is not None]
        if not vals:
            continue  # 待发布：不判命中，不兜底 0 值
        c = r.condition or {}
        t = r.rule_type
        hit: tuple[str, str] | None = None  # (period, detail)

        if t == "threshold":
            clauses = c.get("or") or []
            for cl in clauses:
                op, thr = cl["op"], cl["value"]
                if _OPS[op](vals[-1], thr):
                    hit = (s[-1][0], f"{r.indicator} {_fmt(vals[-1])} 触发阈值（{op}{_fmt(thr)}）")
                    break

        elif t == "streak":
            n, op, thr = c["n"], c.get("op", ">="), c["value"]
            if len(vals) >= n and all(_OPS[op](v, thr) for v in vals[-n:]):
                hit = (s[-1][0], f"{r.indicator} 连续 {n} 期 {op}{_fmt(thr)}（末值 {_fmt(vals[-1])}）")

        elif t == "flip":
            if len(vals) >= 2 and vals[-1] * vals[-2] < 0:
                d = "由负转正" if vals[-1] > 0 else "由正转负"
                hit = (s[-1][0], f"{r.indicator} 符号翻转{d}（{_fmt(vals[-2])} → {_fmt(vals[-1])}）")

        elif t == "cum_change":
            n, pct = c["n"], c["pct"]
            diffs = [vals[i] - vals[i - 1] for i in range(len(vals) - n, len(vals))] if len(vals) >= n + 1 else []
            if len(diffs) == n and all(d > 0 for d in diffs) and sum(diffs) > pct:
                hit = (s[-1][0], f"{r.indicator} 连续 {n} 期累计上行 {_fmt(sum(diffs))}pct（>{_fmt(pct)}）")

        elif t == "decline":
            n = c["n"]
            diffs = [vals[i] - vals[i - 1] for i in range(len(vals) - n, len(vals))] if len(vals) >= n + 1 else []
            if len(diffs) == n and all(d < 0 for d in diffs):
                hit = (s[-1][0], f"{r.indicator} 连续 {n} 期回落（末值 {_fmt(vals[-1])}）")

        if hit:
            hits.append(WarnHit(r.rule_code, hit[0], r.indicator, hit[1], r.level))
    return hits


# ---------------------------------------------------------------------------
# I/O 层（pg / sqlite 双方言；sqlite 供离线集成测试）
# ---------------------------------------------------------------------------

def load_rules(conn, dialect: str = "postgres") -> list[WarnRule]:
    """读取启用规则（启停即时生效，R-AD-17）。"""
    cur = conn.execute(
        "SELECT rule_code, indicator, rule_type, condition_json, level"
        " FROM signal.macro_warn_rule WHERE enabled ORDER BY rule_code",
    )
    rules = []
    for row in cur.fetchall():
        cond = row[3]
        if isinstance(cond, str):
            cond = json.loads(cond)
        rules.append(WarnRule(row[0], row[1], row[2], cond, row[4]))
    return rules


def load_series(conn, dialect: str = "postgres") -> dict[str, list[tuple[str, float]]]:
    """读取月频指标序列（升序；同比优先，无同比取原值）。

    M1M2_GAP（M1−M2 剪刀差）无独立落库项，由 M1 / M2 同月对齐真实相减派生，
    期数不齐取交集（不补算，N-AD14-01 同款纪律）。
    """
    cur = conn.execute(
        "SELECT indicator_code, period, val, yoy FROM market.macro_indicator"
        " WHERE freq = 'M' ORDER BY indicator_code, period",
    )
    raw: dict[str, list[tuple[str, float]]] = {}
    for code, period, val, yoy in cur.fetchall():
        v = yoy if yoy is not None else val
        if v is None:
            continue
        raw.setdefault(code, []).append((period, float(v)))

    out = dict(raw)
    m1 = {p: v for p, v in raw.get("M1", [])}
    gap = [(p, round(v - m1[p], 4)) for p, v in raw.get("M2", []) if p in m1]
    if gap:
        out["M1M2_GAP"] = gap
    return out


def save_hits(conn, as_of: str, hits: list[WarnHit], run_id: str | None = None,
              dialect: str = "postgres") -> int:
    """幂等写命中日志（as_of + rule_code + period 冲突即更新）。零写回信号表。"""
    import pandas as pd

    from ..data.storage import upsert_dataframe
    if not hits:
        return 0
    df = pd.DataFrame([{
        "as_of": as_of,
        "rule_code": h.rule_code,
        "period": h.period,
        "indicator": h.indicator,
        "detail": h.detail,
        "level": h.level,
        "run_id": run_id,
    } for h in hits])
    return upsert_dataframe(conn, "signal.macro_warn_hit", df,
                            ("as_of", "rule_code", "period"), dialect=dialect)


def evaluate_asof(conn, as_of: str, run_id: str | None = None, dialect: str = "postgres") -> int:
    """批次评估入口：读规则 → 读序列 → 纯函数判命中 → 写日志。返回命中条数。"""
    rules = load_rules(conn, dialect=dialect)
    series_map = load_series(conn, dialect=dialect)
    hits = evaluate_rules(rules, series_map)
    return save_hits(conn, as_of, hits, run_id=run_id, dialect=dialect)
