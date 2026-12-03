"""MI-07 采集模块单测（dq/data/fetch_micro_real.py，纯函数部分，不依赖网络）。

覆盖：GDP 单季差分 / TTM 阶梯 as-of / 比值与盈利收益率 / 量级体检 /
北交所市值覆盖率 / 组装缺数行为 / 落库行组装。
"""
from __future__ import annotations

import datetime as dt

import pytest

import dq.data.fetch_micro_real as m

# ---------------------------------------------------------------- GDP 单季差分

class TestGdpSingles:
    def test_q1_from_gdpcum(self):
        s = m.gdp_single_quarters({"2026-Q1": None}, {"2026-Q1": 334192.9})
        assert s == {"2026-Q1": 334192.9}

    def test_q1_from_gdp_when_cum_missing(self):
        s = m.gdp_single_quarters({"2026-Q1": 300000.0}, {})
        assert s == {"2026-Q1": 300000.0}

    def test_qn_from_gdp_single(self):
        s = m.gdp_single_quarters({"2025-Q2": 341395.2}, {})
        assert s == {"2025-Q2": 341395.2}

    def test_qn_diff_gdpcum(self):
        # 累计−累计：GDPCUM(2025-Q3) − GDPCUM(2025-Q2)
        s = m.gdp_single_quarters({}, {"2025-Q2": 659861.6, "2025-Q3": 1013967.9})
        assert s["2025-Q3"] == pytest.approx(354106.3)

    def test_q2_diff_via_singles_fallback(self):
        # GDPCUM(Q1) 缺失 → 用已算出的 Q1 单季兜底
        s = m.gdp_single_quarters({"2026-Q1": 334192.9}, {"2026-Q2": 695704.0})
        assert s["2026-Q2"] == pytest.approx(361511.1)

    def test_implausible_yoy_val_not_used(self):
        # 近季 val 列被填成同比个位数 → 不可信，必须走差分
        s = m.gdp_single_quarters({"2025-Q2": 5.3}, {"2025-Q2": 659861.6, "2025-Q1": 318466.4})
        assert s["2025-Q2"] == pytest.approx(341395.2)

    def test_missing_prev_no_extrapolation(self):
        # 前季累计与单季皆缺 → 该季缺数（反例：不得外推）
        s = m.gdp_single_quarters({}, {"2025-Q3": 1013967.9})
        assert "2025-Q3" not in s

    def test_null_values_skipped(self):
        s = m.gdp_single_quarters({"2025-Q1": None}, {"2025-Q1": None})
        assert s == {}


class TestGdpTtm:
    def test_four_quarter_sum(self):
        singles = {"2026-Q1": 1.0, "2026-Q2": 2.0, "2026-Q3": 3.0, "2026-Q4": 4.0}
        assert m.gdp_ttm_by_quarter(singles) == {"2026-Q4": 10.0}

    def test_cross_year_wrap(self):
        singles = {"2025-Q3": 1.0, "2025-Q4": 2.0, "2026-Q1": 3.0, "2026-Q2": 4.0}
        assert m.gdp_ttm_by_quarter(singles) == {"2026-Q2": 10.0}

    def test_missing_quarter_no_ttm(self):
        singles = {"2026-Q1": 1.0, "2026-Q2": 2.0, "2026-Q3": 3.0}  # 缺 2025-Q4
        assert m.gdp_ttm_by_quarter(singles) == {}

    def test_real_shape_ttm_2026q3(self):
        # 实库形状：2025-Q2/Q3 单季由 GDPCUM 差分恢复后，TTM(2026-Q3) 可得
        gdp = {"2025-Q1": 318466.4, "2026-Q1": 334192.9}
        gdpcum = {"2025-Q2": 659861.6, "2025-Q3": 1013967.9, "2025-Q4": 1401879.2,
                  "2026-Q2": 695704.0, "2026-Q3": 1071071.2}
        singles = m.gdp_single_quarters(gdp, gdpcum)
        ttm = m.gdp_ttm_by_quarter(singles)
        assert ttm["2026-Q3"] == pytest.approx(1458982.5, rel=1e-6)


class TestTtmAsof:
    TTM = {"2026-Q2": 100.0, "2026-Q3": 110.0}

    def test_before_publish_none(self):
        assert m.ttm_asof(dt.date(2026, 7, 15), self.TTM) is None

    def test_publish_day_effective(self):
        # Q2 公布日 7-16：当天生效，且只看到 Q2（Q3 尚未公布，禁止引用未来值）
        assert m.ttm_asof(dt.date(2026, 7, 16), self.TTM) == 100.0

    def test_ladder_steps_to_new_quarter(self):
        assert m.ttm_asof(dt.date(2026, 10, 19), self.TTM) == 110.0
        assert m.ttm_asof(dt.date(2026, 10, 18), self.TTM) == 100.0

    def test_empty_ttm(self):
        assert m.ttm_asof(dt.date(2026, 12, 3), {}) is None

    def test_q4_publish_next_year(self):
        assert m.quarter_publish_date("2025-Q4") == dt.date(2026, 1, 18)

    def test_detail_returns_quarter(self):
        v, q = m.ttm_asof_detail(dt.date(2026, 10, 20), self.TTM)
        assert (v, q) == (110.0, "2026-Q3")


# ---------------------------------------------------------------- 比值与体检

class TestRatioAndYield:
    @pytest.mark.parametrize("num,den,expected", [
        (10.0, 4.0, 250.0), (10.0, 0.0, None), (10.0, -1.0, None),
        (None, 10.0, None), (10.0, None, None),
    ])
    def test_ratio_pct(self, num, den, expected):
        assert m.ratio_pct(num, den) == expected

    @pytest.mark.parametrize("pe,expected", [(16.01, pytest.approx(6.2461, rel=1e-4)),
                                             (0.0, None), (-5.0, None), (None, None)])
    def test_earn_yield(self, pe, expected):
        assert m.earn_yield_from_pe(pe) == expected


class TestSanity:
    def test_pass(self):
        assert m.sanity_check_series("FIN_BALANCE", {"20261202": 22220.0}) == []

    def test_fail_reports_violation(self):
        v = m.sanity_check_series("FIN_BALANCE", {"20261202": 9000.0})
        assert len(v) == 1 and "FIN_BALANCE" in v[0]

    def test_unknown_code_rejected(self):
        assert m.sanity_check_series("NOT_A_CODE", {"20261202": 1.0})

    def test_boundary_value_passes(self):
        lo, hi = m.MICRO_CODES["BOND10Y_YIELD"][2]
        assert m.sanity_check_series("BOND10Y_YIELD", {"d": lo, "d2": hi}) == []


# ---------------------------------------------------------------- 北交所市值

class TestBjMktcap:
    SHARES = {"A": 1e8, "B": 2e8, "C": 3e8}

    def test_full_coverage(self):
        closes = {"A": {"20260101": 10.0}, "B": {"20260101": 5.0}, "C": {"20260101": 2.0}}
        cap, cover = m.bj_mktcap_by_day(self.SHARES, closes, ["20260102"])
        assert cap["20260102"] == pytest.approx((1e9 + 1e9 + 6e8) / 1e8)
        assert cover["20260102"] == pytest.approx(1.0)

    def test_suspended_uses_prior_close(self):
        # 停牌股用最近真实收盘价（非外推、非补零）
        closes = {"A": {"20260101": 10.0}, "B": {"20260101": 5.0}, "C": {"20260105": 2.0}}
        cap, _ = m.bj_mktcap_by_day(self.SHARES, closes, ["20260106"])
        assert cap["20260106"] == pytest.approx((1e9 + 1e9 + 6e8) / 1e8)

    def test_low_coverage_day_missing(self):
        # 覆盖率 < 0.8 → 整日缺数（宁可缺数不灌错口径）；分母=窗口内有数据的股票
        closes = {"A": {"20260101": 10.0}, "B": {"20260105": 5.0}}
        cap, cover = m.bj_mktcap_by_day(self.SHARES, closes, ["20260102"])
        assert cap["20260102"] is None
        assert cover["20260102"] == pytest.approx(1 / 2)  # A/B 有数据，C(转板码)不计分母

    def test_no_shares(self):
        cap, cover = m.bj_mktcap_by_day({}, {}, ["20260102"])
        assert cap["20260102"] is None and cover["20260102"] == 0.0

    def test_delisted_code_excluded_from_denominator(self):
        # sina 无数据的转板/退市码（如 920319 空帧）→ 从分母剔除，不永久压低覆盖率
        closes = {"A": {"20260101": 10.0}, "B": {"20260101": 5.0}, "C": {}}
        _, cover = m.bj_mktcap_by_day(self.SHARES, closes, ["20260102"])
        assert cover["20260102"] == pytest.approx(1.0)


# ---------------------------------------------------------------- 组装与落库行

def _full_parts(day: str) -> dict:
    sse = {"mktcap": 629664.45, "float": 593098.85, "amount": 6282.85, "pe": 16.01}
    szse = {"mktcap": 369193.0, "float": 314367.4, "amount": 9836.7}
    return {
        "sse": {day: sse}, "szse": {day: szse},
        "bj_cap": {day: 8000.0},
        "margin_sse": {day: (11776.07, 65.08)},
        "margin_szse": {day: (10445.47, 958.75)},
        "bond": {day: 1.5509},
        "earn": {day: 100.0 / 16.01},
        "ttm": {day: 1458982.5},
    }


class TestBuildSeries:
    def test_all_codes_computed(self):
        day = "20261202"
        seq, degraded = m.build_series([day], _full_parts(day))
        assert degraded == []
        assert seq["ALL_A_MKTCAP"][day] == pytest.approx(629664.45 + 369193.0 + 8000.0)
        assert seq["FLOAT_MKTCAP"][day] == pytest.approx(593098.85 + 314367.4)
        assert seq["TRADE_AMOUNT"][day] == pytest.approx(6282.85 + 9836.7)
        assert seq["FIN_BALANCE"][day] == pytest.approx(11776.07 + 10445.47)
        assert seq["FIN_BUY"][day] == pytest.approx(65.08 + 958.75)
        assert seq["BUFFETT_RATIO"][day] == pytest.approx(
            seq["ALL_A_MKTCAP"][day] / 1458982.5 * 100, rel=1e-6)
        assert seq["FIN_LEV_RATIO"][day] == pytest.approx(
            seq["FIN_BALANCE"][day] / seq["FLOAT_MKTCAP"][day] * 100, rel=1e-6)
        assert seq["DEAL_LEV_RATIO"][day] == pytest.approx(
            seq["FIN_BUY"][day] / seq["TRADE_AMOUNT"][day] * 100, rel=1e-6)
        assert seq["ERP_SPREAD"][day] == pytest.approx(
            seq["EARN_YIELD"][day] - seq["BOND10Y_YIELD"][day], rel=1e-6)

    def test_bj_missing_degrades_whole_day_mktcap(self):
        parts = _full_parts("20261202")
        parts["bj_cap"] = {}
        seq, degraded = m.build_series(["20261202"], parts)
        assert "20261202" not in seq["ALL_A_MKTCAP"]
        assert "20261202" not in seq["BUFFETT_RATIO"]
        assert any("北交所" in d for d in degraded)

    def test_component_missing_no_zero_fill(self):
        # 分量缺 → 派生码缺数，且绝不出现 0 值兜底
        parts = _full_parts("20261202")
        parts["margin_szse"] = {}
        seq, _ = m.build_series(["20261202"], parts)
        assert "20261202" not in seq["FIN_BALANCE"]
        assert "20261202" not in seq["FIN_BUY"]
        assert "20261202" not in seq["FIN_LEV_RATIO"]

    def test_bond_missing_erp_missing(self):
        parts = _full_parts("20261202")
        parts["bond"] = {}
        seq, _ = m.build_series(["20261202"], parts)
        assert "20261202" not in seq["BOND10Y_YIELD"]
        assert "20261202" not in seq["ERP_SPREAD"]
        assert seq["EARN_YIELD"]["20261202"]  # 主分量仍在

    def test_multi_day_output_sorted_codes(self):
        days = ["20261201", "20261202"]
        seq, _ = m.build_series(days, _full_parts("20261202") | {
            "bj_cap": {d: 8000.0 for d in days},
            "margin_sse": {d: (11776.07, 65.08) for d in days},
            "margin_szse": {d: (10445.47, 958.75) for d in days},
            "bond": {d: 1.5509 for d in days},
            "earn": {d: 6.246 for d in days},
            "ttm": {d: 1458982.5 for d in days},
            "sse": {d: _full_parts("20261202")["sse"][ "20261202"] for d in days},
            "szse": {d: _full_parts("20261202")["szse"]["20261202"] for d in days},
        })
        assert set(seq) == set(m.MICRO_CODES)
        assert list(seq["BUFFETT_RATIO"]) == days


class TestBuildRows:
    def test_row_shape_and_period(self):
        day = "20261202"
        seq, _ = m.build_series([day], _full_parts(day))
        rows = m.build_rows(seq, run_id="r1")
        assert rows, "应产出非空行集"
        for r in rows:
            assert r["freq"] == "D"
            assert r["period"] == "2026-12-02"
            assert r["run_id"] == "r1"
            assert r["indicator_name"] == m.MICRO_CODES[r["indicator_code"]][0]
            assert r["unit"] == m.MICRO_CODES[r["indicator_code"]][1]
            assert r["val"] is not None

    def test_gdp_publish_time_is_quarter_publish_date(self):
        day = "20261202"
        seq, _ = m.build_series([day], _full_parts(day))
        rows = m.build_rows(seq, run_id="r1", gdp_publish={"20261202": dt.date(2026, 10, 19)})
        gdp_row = next(r for r in rows if r["indicator_code"] == "GDP_TTM")
        assert gdp_row["publish_time"] == dt.datetime(2026, 10, 19, 10, 0)
        other = next(r for r in rows if r["indicator_code"] == "FIN_BALANCE")
        assert other["publish_time"] == dt.datetime(2026, 12, 2, 0, 0)

    def test_val_rounded(self):
        seq = {"FIN_LEV_RATIO": {"20261202": 2.45012345678}}
        rows = m.build_rows(seq, run_id="r1")
        assert rows[0]["val"] == 2.4501

    def test_source_within_varchar16(self):
        # DDL：source varchar(16) —— 全部 source 标签必须 ≤16 字符（防 StringDataRightTruncation）
        seq, _ = m.build_series(["20261202"], _full_parts("20261202"))
        rows = m.build_rows(seq, run_id="r1",
                            day_source={"ALL_A_MKTCAP": "sse+szse+bse",
                                        "FLOAT_MKTCAP": "sse+szse",
                                        "TRADE_AMOUNT": "sse+szse",
                                        "FIN_BALANCE": "ak-margin",
                                        "FIN_BUY": "ak-margin",
                                        "BUFFETT_RATIO": "sse+szse+bse+gdp",
                                        "FIN_LEV_RATIO": "ak-margin+mkt",
                                        "DEAL_LEV_RATIO": "ak-margin+amt",
                                        "ERP_SPREAD": "sse+ak-bond",
                                        "EARN_YIELD": "sse",
                                        "BOND10Y_YIELD": "ak-bond",
                                        "GDP_TTM": "gdp-ttm"})
        assert all(len(r["source"]) <= 16 for r in rows)


class TestWindow:
    def test_year_window(self):
        s, e = m.year_window(dt.date(2026, 12, 3))
        assert e == "20261203"
        assert s == "20251203"


# ---------------------------------------------------------------- 全流程（mock 采集器，不触网络）

DAYS = ["20261201", "20261202"]

GDP_DB = ({"2026-Q1": 334192.9},
          {"2025-Q3": 1013967.9, "2025-Q4": 1401879.2, "2026-Q2": 695704.0, "2026-Q3": 1071071.2})


def _patch_collectors(monkeypatch, *, margin_fail=False, bond_fail=False, bj_fail=False):
    """把全部在线采集器替换为确定性 fake（量级落在体检区间内）。"""
    def sse_deal(day: str) -> dict:
        return {"mktcap": 629664.45, "float": 593098.85, "amount": 6282.85, "pe": 16.01}

    def szse(day: str) -> dict:
        return {"mktcap": 369193.0, "float": 314367.4, "amount": 9836.7}

    def margin_sse(start: str, end: str) -> dict:
        if margin_fail:
            raise RuntimeError("站点故障（模拟）")
        return {d: (11776.07, 65.08) for d in DAYS}

    def margin_szse(day: str):
        return (10445.47, 958.75)

    def bond(start: str) -> dict:
        if bond_fail:
            raise RuntimeError("站点故障（模拟）")
        return {d: 1.5509 for d in DAYS}

    def bj_setup():
        if bj_fail:
            raise RuntimeError("站点故障（模拟）")
        return {"430047": 1e8, "832000": 2e8}, ["430047", "832000"]

    def bj_close(code: str, start: str, end: str) -> dict:
        return {d: 10.0 for d in DAYS}

    def gdp_db(conn):
        return GDP_DB

    def gdp_ak():
        return {}, {}

    monkeypatch.setattr(m, "collect_sse_deal", sse_deal)
    monkeypatch.setattr(m, "collect_szse_summary", szse)
    monkeypatch.setattr(m, "collect_margin_sse", margin_sse)
    monkeypatch.setattr(m, "collect_margin_szse", margin_szse)
    monkeypatch.setattr(m, "collect_bond10y", bond)
    monkeypatch.setattr(m, "collect_bj_setup", bj_setup)
    monkeypatch.setattr(m, "collect_bj_close", bj_close)
    monkeypatch.setattr(m, "collect_gdp_from_db", gdp_db)
    monkeypatch.setattr(m, "collect_gdp_akshare", gdp_ak)
    monkeypatch.setattr(m.time, "sleep", lambda _: None)


class TestRunCollection:
    def test_dry_run_no_write(self, monkeypatch, capsys):
        _patch_collectors(monkeypatch)
        calls = []
        monkeypatch.setattr(m, "upsert_dataframe",
                            lambda *a, **k: calls.append(a) or 0)
        conn = type("C", (), {"commit": lambda self: None})()
        msg = m.run_collection(conn, "20251203", "20261203", "r1", dry_run=True)
        assert "dry-run" in msg and "12/12" in msg
        assert calls == []  # 未写库

    def test_write_calls_upsert_with_rows(self, monkeypatch):
        _patch_collectors(monkeypatch)
        seen = {}

        def fake_upsert(conn, table, df, keys, dialect="postgres"):
            seen["table"], seen["keys"], seen["codes"] = table, keys, set(df["indicator_code"])
            seen["rows"] = len(df)
            return len(df)

        committed = []
        monkeypatch.setattr(m, "upsert_dataframe", fake_upsert)
        conn = type("C", (), {"commit": lambda self: committed.append(1)})()
        msg = m.run_collection(conn, "20251203", "20261203", "r1")
        assert "落库" in msg
        assert seen["table"] == "market.macro_indicator"
        assert seen["keys"] == ("indicator_code", "freq", "period")
        assert seen["codes"] == set(m.MICRO_CODES)
        assert committed == [1]

    def test_sanity_reject_out_of_range_code(self, monkeypatch):
        _patch_collectors(monkeypatch)
        # 融资余额放大 10 倍 → FIN_BALANCE 超区间 → 整码拒绝，FIN_LEV_RATIO 连带缺数
        monkeypatch.setattr(m, "collect_margin_sse",
                            lambda s, e: {d: (117760.7, 65.08) for d in DAYS})
        seen = {}

        def fake_upsert(conn, table, df, keys, dialect="postgres"):
            seen["codes"] = set(df["indicator_code"])
            return len(df)

        monkeypatch.setattr(m, "upsert_dataframe", fake_upsert)
        conn = type("C", (), {"commit": lambda self: None})()
        msg = m.run_collection(conn, "20251203", "20261203", "r1")
        assert "FIN_BALANCE" in msg and "拒绝" in msg
        assert "FIN_BALANCE" not in seen["codes"]
        assert "FIN_LEV_RATIO" not in seen["codes"]
        assert "ALL_A_MKTCAP" in seen["codes"]  # 其他码不受牵连

    def test_axis_failure_aborts(self, monkeypatch):
        _patch_collectors(monkeypatch, margin_fail=True)
        conn = type("C", (), {"commit": lambda self: None})()
        with pytest.raises(RuntimeError, match="交易日轴不可得"):
            m.run_collection(conn, "20251203", "20261203", "r1")

    def test_bj_fail_degrades_mktcap_only(self, monkeypatch, capsys):
        _patch_collectors(monkeypatch, bj_fail=True)
        seen = {}

        def fake_upsert(conn, table, df, keys, dialect="postgres"):
            seen["codes"] = set(df["indicator_code"])
            return len(df)

        monkeypatch.setattr(m, "upsert_dataframe", fake_upsert)
        conn = type("C", (), {"commit": lambda self: None})()
        m.run_collection(conn, "20251203", "20261203", "r1")
        assert "ALL_A_MKTCAP" not in seen["codes"]     # 北交所缺 → 全A口径缺，不入库
        assert "BUFFETT_RATIO" not in seen["codes"]
        assert "FLOAT_MKTCAP" in seen["codes"]          # 沪深口径不受影响
        assert "北交所" in capsys.readouterr().out

    def test_bond_fail_degrades_erp(self, monkeypatch):
        _patch_collectors(monkeypatch, bond_fail=True)
        seen = {}

        def fake_upsert(conn, table, df, keys, dialect="postgres"):
            seen["codes"] = set(df["indicator_code"])
            return len(df)

        monkeypatch.setattr(m, "upsert_dataframe", fake_upsert)
        conn = type("C", (), {"commit": lambda self: None})()
        m.run_collection(conn, "20251203", "20261203", "r1")
        assert "BOND10Y_YIELD" not in seen["codes"]
        assert "ERP_SPREAD" not in seen["codes"]
        assert "EARN_YIELD" in seen["codes"]

    def test_limit_restricts_days(self, monkeypatch):
        _patch_collectors(monkeypatch)
        seen = {}

        def fake_upsert(conn, table, df, keys, dialect="postgres"):
            seen["periods"] = sorted(set(df["period"]))
            return len(df)

        monkeypatch.setattr(m, "upsert_dataframe", fake_upsert)
        conn = type("C", (), {"commit": lambda self: None})()
        m.run_collection(conn, "20251203", "20261203", "r1", limit=1)
        assert seen["periods"] == ["2026-12-02"]  # 最近 1 个交易日

    def test_diagnosis_printed_on_component_fail(self, monkeypatch, capsys):
        _patch_collectors(monkeypatch)
        monkeypatch.setattr(m, "collect_szse_summary",
                            lambda d: (_ for _ in ()).throw(RuntimeError("站点挂")))
        conn = type("C", (), {"commit": lambda self: None})()
        m.run_collection(conn, "20251203", "20261203", "r1", dry_run=True)
        out = capsys.readouterr().out
        assert "诊断提示" in out  # 降级前诊断留痕（硬约束 13）


class TestCli:
    def test_main_defaults_and_dry_run(self, monkeypatch):
        _patch_collectors(monkeypatch)
        rec = {}

        def fake_run(conn, start, end, run_id, limit=None, dry_run=False, sleep=0.1,
                     margin_sleep=2.5):
            rec.update(start=start, end=end, run_id=run_id, dry_run=dry_run, limit=limit,
                       sleep=sleep, margin_sleep=margin_sleep)
            return "dry-run：ok"

        monkeypatch.setattr(m, "run_collection", fake_run)

        class FakeConn:
            def close(self): ...
        import psycopg2 as _ps
        monkeypatch.setattr(_ps, "connect", lambda dsn: FakeConn())
        rc = m.main(["--dry-run", "--end", "2026-12-03", "--start", "2025-12-03", "--limit", "5"])
        assert rc == 0
        assert (rec["start"], rec["end"]) == ("20251203", "20261203")
        assert rec["dry_run"] is True and rec["limit"] == 5
        assert rec["run_id"].startswith(m.RUN_ID_PREFIX)

    def test_default_window_is_one_year(self, monkeypatch):
        _patch_collectors(monkeypatch)
        rec = {}

        def fake_run(conn, start, end, run_id, limit=None, dry_run=False, sleep=0.1,
                     margin_sleep=2.5):
            rec.update(start=start, end=end)
            return "ok"

        monkeypatch.setattr(m, "run_collection", fake_run)

        class FakeConn:
            def close(self): ...
        import psycopg2 as _ps
        monkeypatch.setattr(_ps, "connect", lambda dsn: FakeConn())
        m.main(["--dry-run", "--end", "2026-12-03"])
        assert (rec["start"], rec["end"]) == ("20251203", "20261203")


# ---------------------------------------------------------------- 采集器解析层（fake akshare，不触网络）

import pandas as pd  # noqa: E402


class FakeAk:
    """akshare 接口最小 fake：列名/单位与线上实测一致。"""

    def stock_sse_deal_daily(self, date):
        return pd.DataFrame({
            "单日情况": ["市价总值", "流通市值", "成交金额", "平均市盈率"],
            "股票": [630559.82, 593768.66, 6283.61, 16.01],
            "主板A": [536293.16, 514000.49, 4864.77, 14.61],
            "主板B": [895.37, 669.81, 0.75, 9.21],
            "科创板": [93371.29, 79098.36, 1418.08, 63.92],
        })

    def stock_szse_summary(self, date):
        return pd.DataFrame({
            "证券类别": ["股票", "主板A股", "主板B股", "创业板A股", "债券"],
            "数量": [2941, 1494, 36, 1411, 19572],
            "成交金额": [9.837208e11, 4.921895e11, 5.143130e7, 4.914798e11, 3.616125e11],
            "总市值": [3.695225e13, 2.197782e13, 3.295190e10, 1.494148e13, None],
            "流通市值": [3.146968e13, 1.951564e13, 3.293745e10, 1.192110e13, None],
        })

    def stock_margin_sse(self, start_date, end_date):
        return pd.DataFrame({
            "信用交易日期": ["20261102", "20261201"],
            "融资余额": [1192247511122.0, 1177606581980.0],
            "融资买入额": [72503743007.0, 65078383144.0],
        })

    def stock_margin_szse(self, date):
        return pd.DataFrame({"融资买入额": [958.75], "融资余额": [10445.47]})

    def bond_zh_us_rate(self, start_date):
        return pd.DataFrame({"日期": ["2026-12-01", "2026-12-02"],
                             "中国国债收益率10年": [1.5626, 1.5509], "美国国债收益率10年": [5.06, 5.07]})

    def stock_info_bj_name_code(self):
        return pd.DataFrame({"证券代码": ["430047", "832000"], "总股本": [1e8, 2e8]})

    def stock_zh_a_daily(self, symbol, start_date, end_date):
        return pd.DataFrame({"date": ["2026-12-01", "2026-12-02"], "close": [10.0, 10.5]})

    def macro_china_gdp(self):
        return pd.DataFrame({
            "季度": ["2026年第1-3季度", "2026年第1-2季度", "2026年第1季度"],
            "国内生产总值-绝对值": [1071071.2, 695704.0, 334192.9],
        })


@pytest.fixture()
def fake_ak(monkeypatch):
    monkeypatch.setattr(m, "_ak", lambda: FakeAk())
    return FakeAk()


class TestCollectors:
    def test_margin_sse_yuan_to_yi(self, fake_ak):
        out = m.collect_margin_sse("20261101", "20261202")
        assert out["20261201"][0] == pytest.approx(11776.07, rel=1e-6)  # 元→亿
        assert out["20261201"][1] == pytest.approx(650.78, rel=1e-3)
        assert list(out) == sorted(out)  # 升序（确定性）

    def test_margin_szse_passthrough_yi(self, fake_ak):
        assert m.collect_margin_szse("20261202") == (10445.47, 958.75)

    def test_sse_deal_a_share_cols(self, fake_ak):
        out = m.collect_sse_deal("20261202")
        assert out["mktcap"] == pytest.approx(536293.16 + 93371.29)   # 主板A+科创板（不含B）
        assert out["float"] == pytest.approx(514000.49 + 79098.36)
        assert out["amount"] == pytest.approx(4864.77 + 1418.08)
        assert out["pe"] == pytest.approx(16.01)                       # 股票列（沪市平均PE）

    def test_szse_summary_a_share_rows_yuan_to_yi(self, fake_ak):
        out = m.collect_szse_summary("20261202")
        assert out["mktcap"] == pytest.approx((2.197782e13 + 1.494148e13) / 1e8)
        assert out["float"] == pytest.approx((1.951564e13 + 1.192110e13) / 1e8)
        assert out["amount"] == pytest.approx((4.921895e11 + 4.914798e11) / 1e8)

    def test_bond10y_date_format(self, fake_ak):
        out = m.collect_bond10y("20261201")
        assert out == {"20261201": 1.5626, "20261202": 1.5509}  # YYYYMMDD 归一 + 仅中国10Y

    def test_bj_setup_and_close(self, fake_ak):
        shares, codes = m.collect_bj_setup()
        assert shares == {"430047": 1e8, "832000": 2e8}
        closes = m.collect_bj_close("430047", "20261201", "20261202")
        assert closes["20261202"] == 10.5

    def test_gdp_akshare_rows(self, fake_ak):
        gdp, gdpcum = m.collect_gdp_akshare()
        assert gdp == {"2026-Q1": 334192.9}
        assert gdpcum == {"2026-Q2": 695704.0, "2026-Q3": 1071071.2}


class TestGdpFromDb:
    def test_rows_mapped_by_code(self):
        class FakeCur:
            def execute(self, sql):
                assert "ORDER BY period" in sql  # 实库确定性铁律
            def fetchall(self):
                return [("GDP", "2026-Q1", 334192.9), ("GDPCUM", "2026-Q2", 695704.0),
                        ("GDP", "bad-period", 1.0), ("GDP", "2026-Q3", None)]
        conn = type("C", (), {"cursor": lambda self: FakeCur()})()
        gdp, gdpcum = m.collect_gdp_from_db(conn)
        assert gdp == {"2026-Q1": 334192.9}
        assert gdpcum == {"2026-Q2": 695704.0}


class TestDiagAndJob:
    def test_diag_fail_prints_both_lines(self, capsys):
        m._diag_fail("某源", RuntimeError("boom"))
        out = capsys.readouterr().out
        assert "RuntimeError: boom" in out and "诊断提示" in out

    def test_retry_success_after_transient(self, monkeypatch, capsys):
        calls = []
        def flaky():
            calls.append(1)
            if len(calls) < 3:
                raise ConnectionError("断连（频控模拟）")
            return "ok"
        monkeypatch.setattr(m.time, "sleep", lambda _: None)
        assert m._retry(flaky, "频控源") == "ok"
        assert len(calls) == 3 and "诊断提示" not in capsys.readouterr().out

    def test_retry_exhausted_returns_none(self, monkeypatch, capsys):
        def dead():
            raise ConnectionError("持续断连")
        monkeypatch.setattr(m.time, "sleep", lambda _: None)
        assert m._retry(dead, "站点挂", attempts=2) is None
        assert "诊断提示" in capsys.readouterr().out

    def _ctx(self):
        import datetime as _dt
        from types import SimpleNamespace
        return SimpleNamespace(services={"conn": object()},
                               window_date=_dt.date(2026, 12, 3), run_id="rid-1")

    def test_job_success(self, monkeypatch):
        _patch_collectors(monkeypatch)
        monkeypatch.setattr(m, "upsert_dataframe", lambda *a, **k: 0)
        ctx = self._ctx()
        ctx.services["conn"] = type("C", (), {"commit": lambda self: None})()
        r = m.job_macro_micro(ctx)
        assert r.exit_code == 0 and "macro-micro-real" in r.log_summary

    def test_job_failure_wraps(self, monkeypatch):
        _patch_collectors(monkeypatch, margin_fail=True)
        r = m.job_macro_micro(self._ctx())
        assert r.exit_code == 1 and "失败" in r.log_summary
