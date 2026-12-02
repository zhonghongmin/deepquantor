"""valid_ingest / macro_valid 作业测试（G4 / AD-13 数据前置）。

覆盖：
  - data_to_rows 映射（code/期数/val 列语义，未登记码不入库）
  - audit_range 值域体检（越界拒写、nan 拦截、利润率独立区间）
  - seed JSON 完备性（16 码随仓库分发，全码值域干净）
  - macro_valid 作业：在线成功 / 在线失败降级 seed / 体检违例拒写 / 零写回无关表
"""
from __future__ import annotations

import datetime as dt

import pandas as pd
import pytest

from dq.data.valid_ingest import (
    VALID_CODE_META,
    audit_range,
    data_to_rows,
    load_seed,
)
from dq.jobs_macro import JobContext

# ---------------------------------------------------------------- 映射

class TestDataToRows:
    def test_basic_mapping(self):
        data = {"PPI_PROD_YOY": {"2026-08": 5.0, "2026-09": 6.5, "2026-10": 7.4}}
        rows = data_to_rows(data)
        assert len(rows) == 3
        r = rows[-1]
        assert r["indicator_code"] == "PPI_PROD_YOY"
        assert r["freq"] == "M"
        assert r["period"] == "2026-10"
        assert r["val"] == 7.4
        assert r["yoy"] is None  # 同比值放 val 列（web yoy 优先回退 val）
        assert r["unit"] == "%"
        assert r["source"] == "nbs"

    def test_unregistered_code_skipped(self):
        rows = data_to_rows({"MADE_UP": {"2026-09": 1.0}})
        assert rows == []

    def test_nan_periods_skipped(self):
        data = {"IND_VA_YOY": {"2026-01": 5.0, "2026-02": float("nan"), "2026-03": 6.0}}
        rows = data_to_rows(data)
        periods = [r["period"] for r in rows]
        assert "2026-02" not in periods  # 真实缺期跳过，不补零（N-AD13-01）
        assert len(rows) == 2

    def test_months_window_keeps_latest(self):
        series = {f"2025-{m:02d}": 1.0 for m in range(1, 13)}
        rows = data_to_rows({"RETAIL_YOY": series}, months=6)
        assert len(rows) == 6
        assert rows[-1]["period"] == "2025-12"


# ---------------------------------------------------------------- 值域体检

class TestAuditRange:
    def test_clean_pass(self):
        assert audit_range({"FAI_YOY": {"2026-10": -8.1}}) == []

    def test_out_of_range_rejected(self):
        bad = audit_range({"RETAIL_YOY": {"2026-10": 500.0}})
        assert len(bad) == 1
        assert "RETAIL_YOY" in bad[0]

    def test_nan_rejected(self):
        assert len(audit_range({"IND_VA_YOY": {"2026-10": float("nan")}})) == 1

    def test_margin_independent_range(self):
        # 营业收入利润率区间 [0, 50]：负利润率拒写
        assert len(audit_range({"IND_PROFIT_MARGIN": {"2026-09": -2.0}})) == 1
        # 同比宽区间 [-100, 200]：PPI 采掘 27.9 合法
        assert audit_range({"PPI_MINING_YOY": {"2026-10": 27.9}}) == []


# ---------------------------------------------------------------- seed 完备性

class TestSeed:
    def test_seed_has_all_15_codes(self):
        seed = load_seed()
        # 24 码新不变式（R-AD-18）：seed ⊆ META；seed 仅 16 码，扩容另行决策
        assert set(seed) <= set(VALID_CODE_META)
        assert len(seed) == 16

    def test_seed_values_in_range(self):
        seed = load_seed()
        assert audit_range(seed) == []

    def test_seed_has_recent_periods(self):
        seed = load_seed()
        for code, series in seed.items():
            assert len(series) >= 5, f"{code} 期数不足：{len(series)}"


# ---------------------------------------------------------------- 作业接线

@pytest.fixture()
def job_ctx(monkeypatch):
    """最小 JobContext：sqlite 内存Conn 替身 + upsert 捕获。"""
    captured: dict = {"dfs": []}

    def fake_upsert(conn, table, df, key_cols, dialect="postgres"):
        captured["dfs"].append(df.copy())
        captured["table"] = table
        return len(df)

    monkeypatch.setattr("dq.data.storage.upsert_dataframe", fake_upsert, raising=False)
    # jobs_macro 内是 from .data.storage import upsert_dataframe 局部导入，
    # 也要 patch 该引用
    import dq.data.storage as storage
    monkeypatch.setattr(storage, "upsert_dataframe", fake_upsert)

    class FakeConn:
        def cursor(self):
            raise AssertionError("macro_valid 不应查 DB 重合期（全为新增码）")

    ctx = JobContext(
        job_key="macro-valid",
        run_id="test-valid-1",
        window_date=dt.date(2026, 11, 29),
        services={"conn": FakeConn(), "macro_indicator_table": "market.macro_indicator",
                  "dialect": "postgres", "valid_months": 8},
    )
    return ctx, captured


class TestMacroValidJob:
    def test_online_failure_falls_back_to_seed(self, job_ctx, monkeypatch):
        ctx, captured = job_ctx
        import dq.jobs_macro as jobs

        def boom(months):
            raise RuntimeError("network down")

        # macro_valid 内部局部导入，直接 patch collector
        import dq.data.valid_collector as vc
        monkeypatch.setattr(vc, "collect_valid", boom)
        res = jobs.macro_valid(ctx)
        assert res.exit_code == 0
        assert "seed JSON" in res.log_summary
        assert len(captured["dfs"]) == 1
        codes = set(captured["dfs"][0]["indicator_code"])
        # 24 码新不变式：降级写入码集 ⊆ META，且含既有 16 码
        assert codes <= set(VALID_CODE_META)
        assert set(load_seed()) <= codes

    def test_online_success_uses_live_data(self, job_ctx, monkeypatch):
        ctx, captured = job_ctx
        import dq.data.valid_collector as vc
        import dq.jobs_macro as jobs

        live = {"IND_VA_YOY": {"2026-06": 5.0, "2026-07": 5.2, "2026-08": 4.8}}
        monkeypatch.setattr(vc, "collect_valid", lambda months: live)
        res = jobs.macro_valid(ctx)
        assert res.exit_code == 0
        assert "在线采集" in res.log_summary
        df = captured["dfs"][0]
        assert set(df["indicator_code"]) == {"IND_VA_YOY"}
        assert (df["val"] == [5.0, 5.2, 4.8]).all()

    def test_audit_violation_blocks_write(self, job_ctx, monkeypatch):
        ctx, captured = job_ctx
        import dq.data.valid_collector as vc
        import dq.jobs_macro as jobs

        bad = {"RETAIL_YOY": {"2026-10": 9999.0}}
        monkeypatch.setattr(vc, "collect_valid", lambda months: bad)
        res = jobs.macro_valid(ctx)
        assert res.exit_code == 1
        assert "值域体检未通过" in res.log_summary
        assert captured["dfs"] == []  # 拒写：零落库

    def test_job_registered(self):
        from dq.registry import JOBS

        assert "macro-valid" in JOBS


# ---------------------------------------------------------------- 静态护栏

def test_no_padding_in_rows():
    """防造假红线：行值必须全部有限，不允许补零/前值填充产物。"""
    seed = load_seed()
    for series in seed.values():
        for v in series.values():
            assert v is not None and pd.notna(v)
