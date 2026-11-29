"""AD-14 预警命中引擎单测（Spec §4.3 断言 + N-AD14-01/02 反例）。

- A-AD14-04：给定 CPI 1.3% → AL-01 命中 1 条且级别 warn
- A-AD14-05：给定 PMI 连续 3 期 ≥50 → AL-03 命中 1 条
- N-AD14-01：指标待发布 → 不判命中、不出现 0 值兜底
- N-AD14-02：命中前后 signal.macro_signal 快照逐字段全等（零写回，sqlite 集成）
"""
from __future__ import annotations

import json

import pandas as pd
import pytest

from dq.macro.warn_engine import (
    WarnRule,
    evaluate_asof,
    evaluate_rules,
    load_rules,
    load_series,
    save_hits,
)

P = "2026-10"
R_CPI = WarnRule("AL-01", "CPI", "threshold", {"or": [{"op": ">", "value": 1.2}]}, "warn")
R_CPI_STREAK = WarnRule("AL-02", "CPI", "streak", {"op": ">=", "value": 1.0, "n": 3}, "info")
R_PMI = WarnRule("AL-03", "PMI", "streak", {"op": ">=", "value": 50, "n": 3}, "warn")
R_PMI_BAND = WarnRule("AL-04", "PMI", "threshold",
                      {"or": [{"op": "<", "value": 49.5}, {"op": ">", "value": 50.5}]}, "info")
R_PPI = WarnRule("AL-05", "PPI", "cum_change", {"n": 3, "pct": 1.0}, "ref")
R_GAP = WarnRule("AL-06", "M1M2_GAP", "flip", {}, "info")
R_ENT = WarnRule("AL-07", "CRED_ENT_YOY", "decline", {"n": 2}, "info")
R_ORDER = WarnRule("AL-08", "PMI_ORDER", "threshold",
                   {"or": [{"op": "<", "value": 49}, {"op": ">", "value": 51}]}, "info")


def _series(*vals: float, start="2026-05"):
    """升序月度序列（period 由 start 逐月递增）。"""
    y, m = map(int, start.split("-"))
    out = []
    for v in vals:
        out.append((f"{y}-{m:02d}", v))
        m += 1
        if m > 12:
            y, m = y + 1, 1
    return out


# ---------------------------------------------------------------------------
# 纯函数 evaluate_rules
# ---------------------------------------------------------------------------

class TestEvaluate:
    def test_al01_cpi_13_hits_one_warn(self):
        # A-AD14-04：CPI 1.3% 突破 1.2% → AL-01 命中 1 条、级别 warn
        hits = evaluate_rules([R_CPI], {"CPI": _series(0.8, 1.0, 1.3)})
        assert len(hits) == 1
        h = hits[0]
        assert (h.rule_code, h.level) == ("AL-01", "warn")
        assert h.period == "2026-07"
        assert "1.3" in h.detail and "1.2" in h.detail

    def test_al01_below_threshold_no_hit(self):
        assert evaluate_rules([R_CPI], {"CPI": _series(0.8, 1.0, 1.1)}) == []

    def test_al03_pmi_streak_three_hits(self):
        # A-AD14-05：PMI 连续 3 期 ≥50 → AL-03 命中 1 条
        hits = evaluate_rules([R_PMI], {"PMI": _series(49.8, 50.1, 50.3, 50.5)})
        assert len(hits) == 1 and hits[0].rule_code == "AL-03"
        # 仅 2 期满足 → 不命中（期数不足不做部分判定）
        assert evaluate_rules([R_PMI], {"PMI": _series(50.1, 49.9, 50.3, 50.5)}) == []

    def test_al04_or_clauses(self):
        assert len(evaluate_rules([R_PMI_BAND], {"PMI": _series(50.0, 49.4)})) == 1
        assert len(evaluate_rules([R_PMI_BAND], {"PMI": _series(50.0, 50.6)})) == 1
        assert evaluate_rules([R_PMI_BAND], {"PMI": _series(50.0, 50.2)}) == []

    def test_al05_cum_change(self):
        # 连续 3 期上行且累计 > 1pct → 命中；任一条件不满足 → 不命中
        assert len(evaluate_rules([R_PPI], {"PPI": _series(2.0, 2.4, 2.6, 3.1)})) == 1
        assert evaluate_rules([R_PPI], {"PPI": _series(2.0, 2.4, 2.6, 2.7)}) == []  # 累计 0.7
        assert evaluate_rules([R_PPI], {"PPI": _series(2.0, 2.4, 2.2, 3.1)}) == []  # 非逐期上行

    def test_al06_flip(self):
        assert len(evaluate_rules([R_GAP], {"M1M2_GAP": _series(-0.6, -0.2, 0.3)})) == 1
        assert len(evaluate_rules([R_GAP], {"M1M2_GAP": _series(0.2, 0.1, -0.3)})) == 1
        assert evaluate_rules([R_GAP], {"M1M2_GAP": _series(-0.6, -0.4, -0.2)}) == []

    def test_al07_decline(self):
        assert len(evaluate_rules([R_ENT], {"CRED_ENT_YOY": _series(5.0, 4.6, 4.1)})) == 1
        assert evaluate_rules([R_ENT], {"CRED_ENT_YOY": _series(5.0, 4.6, 4.8)}) == []

    def test_al08_order_band(self):
        assert len(evaluate_rules([R_ORDER], {"PMI_ORDER": _series(49.8, 48.7)})) == 1

    def test_missing_series_no_hit_no_zero_fallback(self):
        # N-AD14-01：待发布 → 不判命中，不出现 0 值兜底
        assert evaluate_rules([R_CPI, R_PMI], {}) == []
        assert evaluate_rules([R_CPI], {"CPI": []}) == []
        # None 期剔除后为空 → 同样不判命中
        assert evaluate_rules([R_CPI], {"CPI": [("2026-09", None)]}) == []

    def test_disabled_rule_excluded(self):
        # 禁用规则不参与评估（由 load_rules WHERE enabled 过滤，此处验证纯函数层输入）
        assert evaluate_rules([], {"CPI": _series(1.3, 1.4)}) == []

    def test_full_al_01_08_seed_matrix(self):
        rules = [R_CPI, R_CPI_STREAK, R_PMI, R_PMI_BAND, R_PPI, R_GAP, R_ENT, R_ORDER]
        series = {
            "CPI": _series(1.05, 1.05, 1.05, 1.3),       # AL-01(1.3>1.2) + AL-02(连续3期≥1.0)
            "PMI": _series(50.2, 50.4, 50.5),            # AL-03；三期均在 [49.5, 50.5] 带内不触 AL-04
            "PPI": _series(2.0, 2.4, 2.6, 3.1),          # AL-05
            "M1M2_GAP": _series(-0.4, 0.2),              # AL-06
            "CRED_ENT_YOY": _series(4.8, 4.4, 4.0),      # AL-07
            "PMI_ORDER": _series(50.5, 50.3),            # AL-08 不触发
        }
        codes = sorted(h.rule_code for h in evaluate_rules(rules, series))
        assert codes == ["AL-01", "AL-02", "AL-03", "AL-05", "AL-06", "AL-07"]


# ---------------------------------------------------------------------------
# I/O 层 + 零写回集成（sqlite 实测，DL-03 同款）
# ---------------------------------------------------------------------------

@pytest.fixture()
def conn():
    import sqlite3
    c = sqlite3.connect(":memory:")
    for schema in ("market", "signal"):
        c.execute(f"ATTACH ':memory:' AS {schema}")
    c.execute("CREATE TABLE market.macro_indicator (indicator_code TEXT, freq TEXT, period TEXT,"
              " val REAL, yoy REAL, PRIMARY KEY (indicator_code, freq, period))")
    c.execute("CREATE TABLE signal.macro_signal (as_of TEXT PRIMARY KEY, regime TEXT,"
              " money_credit TEXT, equity_weight REAL, confidence REAL, signal_json TEXT)")
    c.execute("CREATE TABLE signal.macro_warn_rule (rule_code TEXT PRIMARY KEY, indicator TEXT,"
              " rule_type TEXT, condition_json TEXT, level TEXT, enabled INTEGER)")
    c.execute("CREATE TABLE signal.macro_warn_hit (as_of TEXT, rule_code TEXT, period TEXT,"
              " indicator TEXT, detail TEXT, level TEXT, run_id TEXT,"
              " hit_time TEXT DEFAULT CURRENT_TIMESTAMP,"
              " PRIMARY KEY (as_of, rule_code, period))")

    c.execute("INSERT INTO signal.macro_signal VALUES ('2026-11-15','复苏','双宽',0.62,0.99,'{}')")
    rules = [R_CPI, R_CPI_STREAK, R_PMI, R_PMI_BAND, R_PPI, R_GAP, R_ENT, R_ORDER]
    for r in rules:
        c.execute("INSERT INTO signal.macro_warn_rule VALUES (?,?,?,?,?,1)",
                  (r.rule_code, r.indicator, r.rule_type, json.dumps(r.condition), r.level))
    rows = [
        ("CPI", [(0.8, 0.9), (1.0, 1.05), (1.05, 1.05), (1.3, None)]),
        ("PMI", [(50.2, None), (50.4, None), (50.6, None)]),
        ("M1", [(-0.4, None)]),
        ("M2", [(0.2, None)]),
        ("CRED_ENT_YOY", [(4.8, None), (4.4, None), (4.0, None)]),
    ]
    for code, series in rows:
        for i, (val, yoy) in enumerate(series):
            y, m = divmod(7 + i, 12)
            period = f"{2026 + y}-{(m if m else 12):02d}"
            c.execute("INSERT INTO market.macro_indicator VALUES (?,?,?,?,?)",
                      (code, "M", period, val, yoy))
    c.commit()
    return c


class TestIO:
    def test_load_series_yoy_first_and_gap_derived(self, conn):
        s = load_series(conn, dialect="sqlite")
        # CPI：同比优先（末期 yoy 缺失 → 回落原值 1.3）
        assert [v for _, v in s["CPI"]] == [0.9, 1.05, 1.05, 1.3]
        # M1M2_GAP：M2(0.2) − M1(−0.4) 同月对齐真实相减
        assert s["M1M2_GAP"][0][1] == pytest.approx(0.6, abs=1e-9)

    def test_evaluate_asof_persists_and_idempotent(self, conn):
        as_of = "2026-11-15"
        n1 = evaluate_asof(conn, as_of, run_id="run-test", dialect="sqlite")
        assert n1 > 0
        rows = conn.execute("SELECT rule_code FROM signal.macro_warn_hit WHERE as_of=?"
                            " ORDER BY rule_code", (as_of,)).fetchall()
        codes = [r[0] for r in rows]
        assert "AL-01" in codes and "AL-03" in codes
        n2 = evaluate_asof(conn, as_of, run_id="run-test", dialect="sqlite")
        assert n2 == n1  # 幂等重放
        assert conn.execute("SELECT COUNT(*) FROM signal.macro_warn_hit").fetchone()[0] == n1

    def test_zero_writeback_snapshot_equal(self, conn):
        # N-AD14-02：命中前后 signal.macro_signal 快照逐字段全等
        before = conn.execute("SELECT as_of, regime, money_credit, equity_weight, confidence,"
                              " signal_json FROM signal.macro_signal").fetchall()
        evaluate_asof(conn, "2026-11-15", dialect="sqlite")
        after = conn.execute("SELECT as_of, regime, money_credit, equity_weight, confidence,"
                             " signal_json FROM signal.macro_signal").fetchall()
        assert before == after

    def test_save_hits_empty_returns_zero(self, conn):
        assert save_hits(conn, "2026-11-15", [], dialect="sqlite") == 0

    def test_save_hits_upsert_dataframe_roundtrip(self, conn):
        from dq.macro.warn_engine import WarnHit
        hits = [WarnHit("AL-01", "2026-10", "CPI", "CPI 1.3 触发阈值（>1.2）", "warn")]
        assert save_hits(conn, "2026-11-15", hits, run_id="r1", dialect="sqlite") == 1
        row = conn.execute("SELECT detail, level, run_id FROM signal.macro_warn_hit"
                           " WHERE as_of='2026-11-15' AND rule_code='AL-01'").fetchone()
        assert row == ("CPI 1.3 触发阈值（>1.2）", "warn", "r1")

    def test_rules_json_string_condition(self, conn):
        # sqlite 中 condition_json 为 TEXT → load_rules 自动 json.loads
        rules = load_rules(conn, dialect="sqlite")
        al01 = next(r for r in rules if r.rule_code == "AL-01")
        assert isinstance(al01.condition, dict) and al01.condition["or"][0]["value"] == 1.2

    def test_pandas_upsert_key_conflict_updates(self, conn):
        from dq.macro.warn_engine import WarnHit
        h1 = [WarnHit("AL-01", "2026-10", "CPI", "旧文案", "warn")]
        h2 = [WarnHit("AL-01", "2026-10", "CPI", "新文案", "warn")]
        df = pd.DataFrame([{"as_of": "2026-11-15", "rule_code": h.rule_code, "period": h.period,
                            "indicator": h.indicator, "detail": h.detail, "level": h.level,
                            "run_id": "r"} for h in h1])
        from dq.data.storage import upsert_dataframe
        upsert_dataframe(conn, "signal.macro_warn_hit", df, ("as_of", "rule_code", "period"),
                         dialect="sqlite")
        df2 = pd.DataFrame([{"as_of": "2026-11-15", "rule_code": h.rule_code, "period": h.period,
                             "indicator": h.indicator, "detail": h.detail, "level": h.level,
                             "run_id": "r"} for h in h2])
        upsert_dataframe(conn, "signal.macro_warn_hit", df2, ("as_of", "rule_code", "period"),
                         dialect="sqlite")
        assert conn.execute("SELECT detail FROM signal.macro_warn_hit WHERE rule_code='AL-01'"
                            ).fetchone()[0] == "新文案"
