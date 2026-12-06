"""MI-07a 独立验证（Verifier verifier-crowd）：AD 真实序列采集落库。

命题只来自冻结契约（state.json.contract）：31 个申万一级 L1 行业 AMOUNT、逐日
Top5/All/集中度公式、亿元换算、三码体检区间与首末锚点、243 点、幂等 upsert、
隔离铁律与 dry-run 不写库。测试内自定义标记 V-MI07A-* 对应这些封闭命题，
不引用未编译进 spec.yaml 的断言 ID，避免幽灵标记。
全部输入用 monkeypatch 假 AD 模块与假 conn，不触网、不连数据库。
"""
from __future__ import annotations

import ast
import datetime as dt
import math
import re
import sys
import types
from pathlib import Path

import pandas as pd
import pytest

import dq.data.fetch_crowd_conc as m

D0 = "2025-12-01"
D1 = "2026-12-01"
POINTS = 243
CODES = {"CROWD_CONC", "TOPN_AMOUNT", "ALL_AMOUNT"}
ANCHORS = {
    D0: {"CROWD_CONC": 49.66, "TOPN_AMOUNT": 9299.0, "ALL_AMOUNT": 18725.0},
    D1: {"CROWD_CONC": 57.22, "TOPN_AMOUNT": 10867.0, "ALL_AMOUNT": 18989.0},
}
RANGES = {
    "CROWD_CONC": (30.0, 70.0),
    "TOPN_AMOUNT": (3000.0, 25000.0),
    "ALL_AMOUNT": (8000.0, 42000.0),
}
UPDATED = dt.datetime(2026, 12, 6, tzinfo=dt.timezone.utc)


# --------------------------------------------------------------- 契约夹具
def _base_511() -> pd.DataFrame:
    """假 get_industry_base_info：511 行，含 31 行 L1 + 480 行非 L1。"""
    rows = [{"INDEX_CODE": f"8010{i:03d}.SI", "LEVEL_TYPE": 1} for i in range(31)]
    rows += [
        {"INDEX_CODE": f"8020{i:03d}.SI", "LEVEL_TYPE": (2, 3, 4)[i % 3]}
        for i in range(480)
    ]
    assert len(rows) == 511
    return pd.DataFrame(rows)


def _amounts(top_yi: float, all_yi: float) -> list[float]:
    """31 行业真实量纲（元）：前 5 合计 top_yi 亿，31 行业合计 all_yi 亿。"""
    return [top_yi * 1e8 / 5] * 5 + [(all_yi - top_yi) * 1e8 / 26] * 26


def _scrambled_31() -> list[float]:
    """非均匀 31 值，最大 5 个放在末尾：验证排序取最大 5，而非任意 5。"""
    yi = [450.0] * 25 + [900.0] + [1000.0, 2000.0, 3000.0, 4000.0, 5000.0]
    assert len(yi) == 31 and len(set(yi)) == 7
    return [v * 1e8 for v in yi]


def _dates_243() -> list[str]:
    bdays = list(pd.bdate_range(D0, D1))
    assert len(bdays) > POINTS
    drop = set(range(10, 10 + len(bdays) - POINTS))  # 剔除非交易日，保留两端锚点
    days = [d for i, d in enumerate(bdays) if i not in drop]
    assert len(days) == POINTS
    assert days[0].strftime("%Y-%m-%d") == D0
    assert days[-1].strftime("%Y-%m-%d") == D1
    return [d.strftime("%Y-%m-%d") for d in days]


def _series_243() -> dict[str, list[float]]:
    days = _dates_243()
    out: dict[str, list[float]] = {}
    for i, day in enumerate(days):
        if i == 0:
            top, total = 9299.0, 18725.0
        elif i == POINTS - 1:
            top, total = 10867.0, 18989.0
        else:
            f = i / (POINTS - 1)
            top = 9299.0 + (10867.0 - 9299.0) * f + 300.0 * math.sin(i / 7.0)
            total = 18725.0 + (18989.0 - 18725.0) * f + 200.0 * math.cos(i / 5.0)
        out[day] = _amounts(top, total)
    return out


class FakeInfoData:
    def __init__(self, by_day: dict[str, list[float]], base: pd.DataFrame | None = None):
        self.by_day = by_day
        self.base = _base_511() if base is None else base
        self.daily_calls: list[tuple[list[str], int, int]] = []

    def get_industry_base_info(self) -> pd.DataFrame:
        return self.base.copy()

    def get_industry_daily(self, codes, begin_date, end_date) -> dict[str, pd.DataFrame]:
        codes = list(codes)
        l1 = set(
            str(c).strip()
            for c, lv in zip(self.base["INDEX_CODE"], self.base["LEVEL_TYPE"])
            if lv == 1
        )
        assert set(codes) == l1 and len(codes) == 31
        self.daily_calls.append((codes, int(begin_date), int(end_date)))
        idx = pd.DatetimeIndex(sorted(self.by_day), name="TRADE_DATE")
        return {
            code: pd.DataFrame(
                {"AMOUNT": [self.by_day[d.strftime("%Y-%m-%d")][j] for d in idx]},
                index=idx,
            )
            for j, code in enumerate(codes)
        }


def _install_fake_ad(monkeypatch, info: FakeInfoData) -> dict:
    calls: dict = {"login": []}
    fake_mod = types.SimpleNamespace(
        login=lambda **kw: calls["login"].append(kw),
        InfoData=lambda: info,
    )
    monkeypatch.setitem(sys.modules, "AmazingData", fake_mod)
    for key, value in {
        "AD_HOST": "127.0.0.1", "AD_PORT": "8600",
        "AD_USERNAME": "fake-user", "AD_PASSWORD": "fake-pass",
    }.items():
        monkeypatch.setenv(key, value)
    return calls


class FakeCursor:
    def __init__(self, conn: "FakeConn"):
        self.conn = conn

    def executemany(self, sql, params):
        self.conn.sql.append(sql)
        self.conn.rows.extend(tuple(p) for p in params)


class FakeConn:
    def __init__(self):
        self.sql: list[str] = []
        self.rows: list[tuple] = []
        self.commits = 0

    def cursor(self) -> FakeCursor:
        return FakeCursor(self)

    def commit(self) -> None:
        self.commits += 1


class BoomConn:
    def cursor(self):
        raise AssertionError("dry-run / 锚点失败路径不得创建 cursor 写库")

    def commit(self):
        raise AssertionError("dry-run / 锚点失败路径不得 commit")


# --------------------------------------------------------------- L1 与公式
def test_l1_selection_from_511_row_fake_base():  # @spec V-MI07A-01
    base = _base_511()
    codes = m.select_l1_codes(base)
    assert len(base) == 511 and len(codes) == 31
    assert codes == sorted(set(codes))
    assert all(c.startswith("8010") for c in codes)
    assert all(not c.startswith("8020") for c in codes)
    with pytest.raises(RuntimeError, match=r"30≠31"):
        m.select_l1_codes(base.iloc[:30])


def test_top5_max_five_nonuniform_and_yuan_to_yi():  # @spec V-MI07A-02
    result, skipped = m.aggregate_daily({D0: _scrambled_31()})
    assert skipped == []
    row = result[D0]
    # 最大 5 个（亿）：5000+4000+3000+2000+1000；总 31 个：25*450+900+15000
    assert row["TOPN_AMOUNT"] == pytest.approx(15000.0, abs=1e-6)
    assert row["ALL_AMOUNT"] == pytest.approx(27150.0, abs=1e-6)
    assert abs(row["TOPN_AMOUNT"] - 14000.0) > 1.0  # 防 Top4
    assert abs(row["TOPN_AMOUNT"] - 2250.0) > 1.0  # 防取前 5 而非最大 5
    assert abs(row["ALL_AMOUNT"] - 27150.0 / 1e4) > 1.0  # 防漏除 1e8


def test_conc_is_top5_over_all_percent_rounded():  # @spec V-MI07A-03
    result, skipped = m.aggregate_daily({D0: _amounts(9299.0, 18725.0)})
    assert skipped == []
    conc = result[D0]["CROWD_CONC"]
    assert conc == round(9299.0 / 18725.0 * 100.0, 2)
    assert conc == 49.66
    assert abs(conc - 9299.0 / 18725.0 * 100.0) <= 0.005


# --------------------------------------------------------------- 体检与跳过
def test_sanity_ranges_inclusive_and_outside():  # @spec V-MI07A-04
    for code, (lo, hi) in RANGES.items():
        row = {"CROWD_CONC": 50.0, "TOPN_AMOUNT": 10000.0, "ALL_AMOUNT": 20000.0}
        row[code] = lo
        assert m.sanity_check_daily(D0, row) == []
        row[code] = hi
        assert m.sanity_check_daily(D0, row) == []
        row[code] = lo - 0.01
        assert any(code in s and D0 in s for s in m.sanity_check_daily(D0, row))
        row[code] = hi + 0.01
        assert any(code in s and D0 in s for s in m.sanity_check_daily(D0, row))


def test_out_of_range_days_skipped_and_reported():  # @spec V-MI07A-05
    cases = {
        "2025-12-02": (_amounts(0.701 * 18000.0, 18000.0), "CROWD_CONC"),
        "2025-12-03": (_amounts(25000.01, 40000.0), "TOPN_AMOUNT"),
        "2025-12-04": (_amounts(25000.0, 42000.01), "ALL_AMOUNT"),
        "2025-12-05": (_amounts(2999.99, 18000.0), "TOPN_AMOUNT"),
    }
    result, skipped = m.aggregate_daily({d: vals for d, (vals, _) in cases.items()})
    assert result == {}
    assert len(skipped) == len(cases)
    for day, (_vals, code) in cases.items():
        reports = [s for s in skipped if day in s]
        assert len(reports) == 1
        assert code in reports[0] and "三码整日跳过" in reports[0]


def test_incomplete_industries_skip_whole_day():  # @spec V-MI07A-06
    result, skipped = m.aggregate_daily({D0: _amounts(9299.0, 18725.0)[:30]})
    assert result == {}
    assert len(skipped) == 1
    assert "行业数 30≠31" in skipped[0] and "不补零" in skipped[0]


# --------------------------------------------------------------- 锚点与点数
def test_anchor_check_pass_and_tampered_first_or_last_fail():  # @spec V-MI07A-07
    lines = m.check_anchors(ANCHORS)
    assert len(lines) >= 6 and all("[PASS]" in s for s in lines)
    assert any(D0 in s and "CROWD_CONC" in s for s in lines)
    assert any(D1 in s and "ALL_AMOUNT" in s for s in lines)
    for day, code, bad in ((D0, "CROWD_CONC", 49.70), (D1, "ALL_AMOUNT", 18999.0)):
        tampered = {k: dict(v) for k, v in ANCHORS.items()}
        tampered[day][code] = bad
        with pytest.raises(ValueError, match="锚点对拍失败"):
            m.check_anchors(tampered)


def test_243_points_with_fake_ad_dry_run(capsys, monkeypatch):  # @spec V-MI07A-08
    info = FakeInfoData(_series_243())
    login = _install_fake_ad(monkeypatch, info)
    msg = m.run_collection(D0, D1, dry_run=True, conn=BoomConn(), run_id="crowd-ad-v")
    out = capsys.readouterr().out
    assert len(info.by_day) == 243
    assert "有效 243 日" in out and "跳过 0 日" in out
    assert "可入库 729 行" in msg and "未写库" in msg and "锚点对拍通过" in msg
    assert len(login["login"]) == 1 and len(info.daily_calls) == 1
    assert info.daily_calls[0][1:] == (20251201, 20261201)


def test_anchor_breach_refuses_write(monkeypatch):  # @spec V-MI07A-09
    data = _series_243()
    data[D0] = _amounts(10000.0, 18725.0)  # 首日 conc 被篡改，锚点必失败
    _install_fake_ad(monkeypatch, FakeInfoData(data))
    with pytest.raises(ValueError, match="锚点对拍失败"):
        m.run_collection(D0, D1, conn=BoomConn(), run_id="crowd-ad-v")


# --------------------------------------------------------------- 行格式与入库
def test_build_rows_codes_period_freq_source_runid():  # @spec V-MI07A-10
    rows = m.build_rows(ANCHORS, "crowd-ad-verify", UPDATED)
    assert len(rows) == 6
    assert {r["indicator_code"] for r in rows} == CODES
    expected_keys = {
        "indicator_code", "freq", "period", "indicator_name", "val", "unit",
        "yoy", "publish_time", "source", "run_id", "updated_at",
    }
    for row in rows:
        assert set(row) == expected_keys
        assert row["freq"] == "D"
        assert re.fullmatch(r"\d{4}-\d{2}-\d{2}", row["period"])
        assert row["publish_time"] == dt.datetime.strptime(row["period"], "%Y-%m-%d")
        assert 0 < len(row["source"]) <= 16
        assert row["run_id"].startswith("crowd-ad")
        assert row["updated_at"] == UPDATED
    vals = {(r["period"], r["indicator_code"]): r["val"] for r in rows}
    assert vals[(D0, "TOPN_AMOUNT")] == pytest.approx(9299.0, abs=1e-6)
    assert vals[(D1, "CROWD_CONC")] == pytest.approx(57.22, abs=1e-6)


def test_write_rows_upsert_sql_and_idempotency():  # @spec V-MI07A-11
    rows = m.build_rows(ANCHORS, "crowd-ad-verify", UPDATED)
    conn = FakeConn()
    assert m.write_rows(conn, rows) == 6
    assert m.write_rows(conn, rows) == 6
    assert conn.commits == 2 and len(conn.rows) == 12
    assert all("INSERT INTO market.macro_indicator" in s for s in conn.sql)
    assert all("ON CONFLICT (indicator_code, freq, period) DO UPDATE" in s
               for s in conn.sql)
    keys = [r[:3] for r in conn.rows]
    assert len(set(keys)) == 6  # 同 PK 两次不产生重复行
    assert {r[0] for r in conn.rows} == CODES
    assert {r[1] for r in conn.rows} == {"D"}
    assert {r[2] for r in conn.rows} == {D0, D1}
    assert conn.rows[:6] == conn.rows[6:]


def test_full_collection_writes_only_three_codes_243_days(monkeypatch):  # @spec V-MI07A-12
    info = FakeInfoData(_series_243())
    _install_fake_ad(monkeypatch, info)
    conn = FakeConn()
    msg = m.run_collection(
        D0, D1, conn=conn, run_id="crowd-ad-verify", updated_at=UPDATED
    )
    assert "落库 729 行" in msg and conn.commits == 1
    assert len(conn.sql) == 1 and len(conn.rows) == 729
    assert {r[0] for r in conn.rows} == CODES
    assert {r[1] for r in conn.rows} == {"D"}
    assert len({r[2] for r in conn.rows}) == 243
    assert all(0 < len(r[8]) <= 16 and r[9].startswith("crowd-ad") for r in conn.rows)
    vals = {(r[2], r[0]): r[4] for r in conn.rows}
    assert vals[(D0, "TOPN_AMOUNT")] == pytest.approx(9299.0, abs=1e-6)
    assert vals[(D0, "ALL_AMOUNT")] == pytest.approx(18725.0, abs=1e-6)
    assert vals[(D1, "TOPN_AMOUNT")] == pytest.approx(10867.0, abs=1e-6)
    assert vals[(D1, "ALL_AMOUNT")] == pytest.approx(18989.0, abs=1e-6)


# --------------------------------------------------------------- 隔离铁律
def test_isolation_forbidden_tokens_codes_and_no_now_as_data_as_of():  # @spec V-MI07A-13
    src = Path(m.__file__).read_text(encoding="utf-8")
    for token in ("equity_weight", "asset_alloc", "macro_signal", "weight"):
        assert re.search(rf"\b{token}\b", src, re.I) is None, token
    crowd_codes = set(re.findall(r"\bCROWD_[A-Z0-9_]+\b", src))
    assert crowd_codes == {"CROWD_CONC"}

    def _is_now(node: ast.AST) -> bool:
        func = node.func
        return (isinstance(func, ast.Name) and func.id == "now") or (
            isinstance(func, ast.Attribute) and func.attr == "now"
        )

    tree = ast.parse(src)
    for node in ast.walk(tree):
        if not isinstance(node, ast.Dict):
            continue
        for key, value in zip(node.keys, node.values):
            if getattr(key, "value", None) not in {"period", "data_as_of", "publish_time"}:
                continue
            assert not any(_is_now(n) for n in ast.walk(value) if isinstance(n, ast.Call))
