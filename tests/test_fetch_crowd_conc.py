"""MI-07a 采集模块单测（纯函数 + monkeypatch 假 AD，不触网、不连库）。

覆盖：L1 筛选 / 逐日聚合公式 / 行业不齐与量级越界跳过 / 锚点对拍 /
period 与 upsert 行格式 / dry-run 不写库 / 三码隔离 / AD 依赖友好报错。
"""
from __future__ import annotations

import builtins
import datetime as dt
import re

import pandas as pd
import pytest

import dq.data.fetch_crowd_conc as m

D0 = "2025-12-01"
D1 = "2026-12-01"
UPDATED = dt.datetime(2026, 12, 6, tzinfo=dt.timezone.utc)


# ------------------------------------------------------------------ fake AD
def _base_df(with_extra_levels: bool = True) -> pd.DataFrame:
    rows = [{"INDEX_CODE": f"8010{i:02d}.SI", "LEVEL_TYPE": 1} for i in range(31)]
    if with_extra_levels:
        rows += [
            {"INDEX_CODE": "8010101.SI", "LEVEL_TYPE": 2},
            {"INDEX_CODE": "8010102.SI", "LEVEL_TYPE": 3},
        ]
    return pd.DataFrame(rows)


def _amounts(top: float, total: float) -> list[float]:
    """31 行业真实量纲（元）：前 5 行业合计 top 亿，31 行业合计 total 亿。"""
    big = [top * 1e8 / 5] * 5
    small = [(total - top) * 1e8 / 26] * 26
    return big + small


class FakeInfoData:
    def __init__(self, amounts_by_day: dict[str, list[float]] | None = None,
                 base: pd.DataFrame | None = None):
        self.amounts_by_day = amounts_by_day or {
            D0: _amounts(9299.0, 18725.0),
            D1: _amounts(10867.0, 18989.0),
        }
        self.base = base if base is not None else _base_df()
        self.daily_calls: list[tuple[list[str], int, int]] = []

    def get_industry_base_info(self) -> pd.DataFrame:
        return self.base

    def get_industry_daily(self, codes, begin_date, end_date) -> dict[str, pd.DataFrame]:
        self.daily_calls.append((list(codes), begin_date, end_date))
        days = sorted(self.amounts_by_day)
        idx = pd.DatetimeIndex(days, name="TRADE_DATE")
        return {
            code: pd.DataFrame(
                {"AMOUNT": [self.amounts_by_day[d][i] for d in days]},
                index=idx,
            )
            for i, code in enumerate(codes)
        }


class FakeAd:
    def __init__(self, info: FakeInfoData):
        self.info = info
        self.login_calls: list[dict] = []

    def login(self, **kwargs):
        self.login_calls.append(kwargs)

    def InfoData(self) -> FakeInfoData:
        return self.info


def _patch_fake_ad(monkeypatch, fake_ad: FakeAd) -> None:
    monkeypatch.setattr(m, "_load_ad", lambda: fake_ad)
    monkeypatch.setenv("AD_USERNAME", "fake-user")
    monkeypatch.setenv("AD_PASSWORD", "fake-pass")
    monkeypatch.setenv("AD_HOST", "127.0.0.1")
    monkeypatch.setenv("AD_PORT", "8600")


class _FakeCursor:
    def __init__(self, sink: dict):
        self.sink = sink

    def executemany(self, sql, params):
        self.sink["sql"] = sql
        self.sink["params"] = list(params)


class _FakeConn:
    def __init__(self, sink: dict | None = None):
        self.sink = sink if sink is not None else {}

    def cursor(self) -> _FakeCursor:
        return _FakeCursor(self.sink)

    def commit(self):
        self.sink["committed"] = True


class _BoomConn:
    def cursor(self):
        raise AssertionError("dry-run / 锚点失败时不得写库")

    def commit(self):
        raise AssertionError("dry-run / 锚点失败时不得提交")


def _anchor_result() -> dict[str, dict[str, float]]:
    return {day: dict(vals) for day, vals in m.ANCHORS.items()}


# ------------------------------------------------------------------ 筛选与聚合
def test_select_l1_codes_filters_to_31():
    codes = m.select_l1_codes(_base_df())
    assert len(codes) == 31
    assert "8010101.SI" not in codes and "8010102.SI" not in codes
    assert codes == sorted(set(codes))


def test_select_l1_codes_rejects_incomplete_universe():
    with pytest.raises(RuntimeError, match="30≠31"):
        m.select_l1_codes(_base_df().iloc[:30])


def test_extract_and_aggregate_formula():
    info = FakeInfoData({D0: _amounts(9299.0, 18725.0)})
    raw = info.get_industry_daily(m.select_l1_codes(info.base), 20251201, 20251201)
    by_day = m.extract_amounts_by_day(raw, D0, D0)
    assert len(by_day[D0]) == 31

    result, skipped = m.aggregate_daily(by_day)
    assert skipped == []
    row = result[D0]
    assert row["TOPN_AMOUNT"] == pytest.approx(9299.0, abs=1e-6)
    assert row["ALL_AMOUNT"] == pytest.approx(18725.0, abs=1e-6)
    assert row[m.MAIN_CODE] == round(9299.0 / 18725.0 * 100, 2)


def test_extract_filters_out_of_window_days():
    days = {
        D0: _amounts(9299.0, 18725.0),
        D1: _amounts(10867.0, 18989.0),
        "2026-12-02": _amounts(10867.0, 18989.0),
    }
    info = FakeInfoData(days)
    raw = info.get_industry_daily(m.select_l1_codes(info.base), 20251201, 20261201)
    by_day = m.extract_amounts_by_day(raw, D0, D1)
    assert set(by_day) == {D0, D1}


def test_incomplete_industries_skip_whole_day():
    result, skipped = m.aggregate_daily({D0: _amounts(9299.0, 18725.0)[:30]})
    assert result == {}
    assert "行业数 30≠31" in skipped[0]


def test_sanity_out_of_range_skips_three_codes():
    by_day = {
        "2025-12-02": _amounts(14000.0, 18725.0),  # conc 74.76 > 70
        "2025-12-03": _amounts(20000.0, 42001.0),  # all 42001 > 42000
    }
    result, skipped = m.aggregate_daily(by_day)
    assert result == {}
    assert len(skipped) == 2
    assert any("CROWD_CONC" in s and "三码整日跳过" in s for s in skipped)
    assert any("ALL_AMOUNT" in s for s in skipped)


def test_sanity_accepts_real_peak_and_rejects_25001():
    peak, skipped = m.aggregate_daily({"2025-12-04": _amounts(23771.0, 39400.0)})
    assert "2025-12-04" in peak and skipped == []
    assert peak["2025-12-04"]["TOPN_AMOUNT"] == pytest.approx(23771.0, abs=1e-6)

    bad, skipped = m.aggregate_daily({"2025-12-05": _amounts(25001.0, 39400.0)})
    assert bad == {}
    assert any("TOPN_AMOUNT" in s and "三码整日跳过" in s for s in skipped)


# ------------------------------------------------------------------ 锚点
def test_check_anchors_pass_returns_detail():
    lines = m.check_anchors(_anchor_result())
    assert len(lines) == 6
    assert all("[PASS]" in line for line in lines)
    assert any(D0 in line and "CROWD_CONC" in line for line in lines)


def test_check_anchors_fail_raises():
    bad = _anchor_result()
    bad[D0]["CROWD_CONC"] = 49.70
    with pytest.raises(ValueError, match="锚点对拍失败"):
        m.check_anchors(bad)


def test_anchor_failure_refuses_write(monkeypatch):
    info = FakeInfoData({D0: _amounts(10000.0, 18725.0), D1: _amounts(10867.0, 18989.0)})
    _patch_fake_ad(monkeypatch, FakeAd(info))
    with pytest.raises(ValueError, match="锚点对拍失败"):
        m.run_collection(D0, D1, conn=_BoomConn())


# ------------------------------------------------------------------ 行格式与 upsert
def test_build_rows_shape_period_and_code_isolation():
    rows = m.build_rows(_anchor_result(), "crowd-ad-test", UPDATED)
    assert len(rows) == 6
    assert {r["indicator_code"] for r in rows} == set(m.CODES)

    expected_keys = {
        "indicator_code", "freq", "period", "indicator_name", "val", "unit",
        "yoy", "publish_time", "source", "run_id", "updated_at",
    }
    for row in rows:
        assert set(row) == expected_keys
        assert row["freq"] == "D"
        assert re.fullmatch(r"\d{4}-\d{2}-\d{2}", row["period"])
        assert row["indicator_name"] == m.CODE_META[row["indicator_code"]][0]
        assert row["unit"] == m.CODE_META[row["indicator_code"]][1]
        assert row["source"] == m.SOURCE_LABEL and len(row["source"]) <= 16
        assert row["run_id"].startswith("crowd-ad")
        assert row["updated_at"] == UPDATED
        assert row["yoy"] is None and row["val"] is not None


def test_write_rows_upsert_format_and_idempotent_sql():
    rows = m.build_rows(_anchor_result(), "crowd-ad-test", UPDATED)
    sink: dict = {}
    n = m.write_rows(_FakeConn(sink), rows)
    assert n == 6 and sink["committed"] is True
    assert "market.macro_indicator" in sink["sql"]
    assert "ON CONFLICT (indicator_code, freq, period) DO UPDATE" in sink["sql"]
    assert {p[0] for p in sink["params"]} == set(m.CODES)
    assert all(p[1] == "D" for p in sink["params"])
    assert len(sink["params"]) == 6


# ------------------------------------------------------------------ 全流程（假 AD）
def test_run_collection_dry_run_never_writes(monkeypatch, capsys):
    fake = FakeAd(FakeInfoData())
    _patch_fake_ad(monkeypatch, fake)
    msg = m.run_collection(D0, D1, dry_run=True, conn=_BoomConn())
    out = capsys.readouterr().out

    assert "未写库" in msg and "锚点对拍通过" in msg
    assert "量级体检" in out and "锚点对拍" in out and "[PASS]" in out
    assert len(fake.login_calls) == 1
    codes, begin, end = fake.info.daily_calls[0]
    assert len(codes) == 31 and (begin, end) == (20251201, 20261201)


def test_run_collection_writes_only_three_codes(monkeypatch):
    _patch_fake_ad(monkeypatch, FakeAd(FakeInfoData()))
    sink: dict = {}
    msg = m.run_collection(D0, D1, conn=_FakeConn(sink), run_id="crowd-ad-test")
    assert "落库 6 行" in msg and sink["committed"] is True
    assert {p[0] for p in sink["params"]} == set(m.CODES)


# ------------------------------------------------------------------ 依赖隔离
def test_load_ad_error_hints_install(monkeypatch):
    real_import = builtins.__import__

    def fake_import(name, *args, **kwargs):
        if name == "AmazingData":
            raise ImportError("mock: not installed")
        return real_import(name, *args, **kwargs)

    monkeypatch.setattr(builtins, "__import__", fake_import)
    with pytest.raises(RuntimeError, match=r"https://gitee\.com/cgs2026/xysz/releases"):
        m._load_ad()
