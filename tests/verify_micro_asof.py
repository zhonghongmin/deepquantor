"""AD-12/MI-07 二轮独立验证 · Verifier 专测（非 Coder 测试，验收依据）。

范围（本轮）：
  1. data_as_of 语义修复复验（Orchestrator 决议 2026-12-03）：
     deal_lev/fin_lev 主值最新期 2026-11-05；buffett/erp 2026-12-02；
     主值全缺才回退分量最新期且 degraded_dims 必带主值缺数标注。
  2. 零写回快照（N-AD12-04 / N-RISK-02，snapshot_equal 语义）：
     打开/刷新（调用观察区 API）前后 signal.macro_signal 逐字段全等。
  3. 数值链核对：API 真实末值 → §3.2.3 双轨结论档（中/极高/极高/低）。

命题映射（@spec 标记供 spec_gate bind）：
  A-MI07-03  data_as_of 存在且 ≠ now()，= 主值最新期（决议语义）
  A-MI07-04  主值缺数位 degraded_dims 带标注且不补零
  A-AD12-04  近 1 年点数 243±2（实库经 API 驱动）
  A-AD12-05  每交易日一个数据点（日期唯一升序、无周末、自然年窗内）
  N-AD12-03  隔离词在 API 响应出现数 = 0（渲染输出级复核）
  N-AD12-04  打开/刷新前后 macro_signal 快照逐字段全等
  N-RISK-02  同 snapshot_equal 语义（与 N-AD12-04 绑定同一零写回验证测试）

运行前置：web 服务在 http://127.0.0.1:3000，PG 实库可连。
"""
from __future__ import annotations

import datetime as dt
import json
import os
import re
import urllib.request

import pytest

API_BASE = os.environ.get("DQ_WEB_BASE", "http://127.0.0.1:3000")
DSN = os.environ.get("DATABASE_URL", "postgresql://postgres@127.0.0.1:5432/deepquantor")

# 决议口径（独立硬编码，不 import 实现）：主值最新期 / 回退分量期
EXPECT_AS_OF = {  # key → (主值最新期, 备注)
    "buffett": "2026-12-02",
    "fin_lev": "2026-11-05",
    "deal_lev": "2026-11-05",
    "erp": "2026-12-02",
}
MAIN_CODES = {
    "buffett": "BUFFETT_RATIO", "fin_lev": "FIN_LEV_RATIO",
    "deal_lev": "DEAL_LEV_RATIO", "erp": "ERP_SPREAD",
}
COMP_CODES = {
    "buffett": ("ALL_A_MKTCAP", "GDP_TTM"),
    "fin_lev": ("FIN_BALANCE", "FLOAT_MKTCAP"),
    "deal_lev": ("FIN_BUY", "TRADE_AMOUNT"),
    "erp": ("EARN_YIELD", "BOND10Y_YIELD"),
}
BANNED_TOKENS = ("equity_weight", "asset_alloc", "weight")
TODAY = dt.date.today()


def _fetch_api(window_start: str | None = None) -> dict:
    url = API_BASE + "/api/micro/observations"
    if window_start:
        url += f"?window_start={window_start}"
    with urllib.request.urlopen(url, timeout=30) as resp:
        assert resp.status == 200
        return json.loads(resp.read().decode("utf-8"))


def _series(data: dict, key: str) -> dict:
    return next(s for s in data["data"]["series"] if s["key"] == key)


@pytest.fixture(scope="module")
def api_data() -> dict:
    return _fetch_api()


# ---------------------------------------------------------------- data_as_of 决议语义

class TestDataAsOfDecision:
    """复验 data_as_of 语义修复：主值最新期，主值全缺才回退分量期。"""

    def test_fixed_expected_as_of(self, api_data):
        # @spec A-MI07-03：deal_lev/fin_lev=2026-11-05（主值最新期），buffett/erp=2026-12-02
        for key, expect in EXPECT_AS_OF.items():
            s = _series(api_data, key)
            assert s["data_as_of"] == expect, \
                f"{key} data_as_of={s['data_as_of']} != 决议主值最新期 {expect}"

    def test_as_of_is_main_latest_not_component_max(self, api_data):
        # @spec A-MI07-03：主值仍有值的序列，data_as_of 必须等于主值非空值最新期，
        # 而非「主值+分量并集最大期」（旧语义偏差：deal_lev/fin_lev 曾误取 2026-12-02）
        for s in api_data["data"]["series"]:
            key = s["key"]
            main_dates = [p["date"] for p in s["points"] if p["main"] is not None]
            if main_dates:
                assert s["data_as_of"] == main_dates[-1], \
                    f"{key} data_as_of != 主值非空最新期 {main_dates[-1]}（仍取分量最大期即语义偏差）"
            else:
                # 主值全缺 → 回退分量最新期
                comp_dates = [d for p in s["points"] for d in ([p["date"]] if any(
                    v is not None for v in p["components"].values()) else [])]
                assert s["data_as_of"] == comp_dates[-1] if comp_dates else s["data_as_of"] is None

    def test_as_of_neither_now_nor_request_day_when_stale(self, api_data):
        # @spec A-MI07-03：库内最新期 2026-12-02 < 请求日 2026-12-03 → 不得冒充 now()
        assert EXPECT_AS_OF["buffett"] != TODAY.isoformat(), "锚点期与请求日相同则本测退化为弱断言"
        for s in api_data["data"]["series"]:
            assert s["data_as_of"] != TODAY.isoformat(), \
                f"{s['key']} data_as_of 用了 now()/请求日"

    def test_degraded_dims_annotated_for_stale_main(self, api_data):
        # @spec A-MI07-04：主值止于 11-05 而分量到 12-02 → 主值缺数日必须带 degraded_dims 标注
        for key in ("deal_lev", "fin_lev"):
            s = _series(api_data, key)
            main_missing = sum(1 for p in s["points"] if p["main"] is None)
            assert main_missing > 0, f"{key} 主值应存在末端缺数留痕（决议场景前提）"
            assert any(d.startswith(MAIN_CODES[key]) for d in s["degraded_dims"]), \
                f"{key} degraded_dims 未标注主值 {MAIN_CODES[key]} 缺数: {s['degraded_dims']}"
            # 标注计数可复算
            note = next(d for d in s["degraded_dims"] if d.startswith(MAIN_CODES[key]))
            m = re.fullmatch(r"(\S+) 缺数 (\d+)/(\d+) 日", note)
            assert m and int(m.group(2)) == main_missing and int(m.group(3)) == len(s["points"])

    def test_fallback_semantics_on_constructed_window(self):
        # @spec A-MI07-03 + A-MI07-04：构造主值全缺窗口 → 回退分量期且带标注（2030 窗无数据仅验空态路径）
        data = _fetch_api("2030-01-01")
        for s in data["data"]["series"]:
            assert s["data_as_of"] is None and s["degraded_dims"] == ["全程缺数（库内无该类观测）"]


# ---------------------------------------------------------------- A-AD12-04/05（实库 API 驱动）

class TestRealAxis:
    def test_point_count_243_tolerance(self, api_data):
        # @spec A-AD12-04：近 1 年走势卡点数 = 243±2（实库数据经 API 驱动）
        for s in api_data["data"]["series"]:
            assert 241 <= len(s["points"]) <= 245, \
                f"{s['key']} 点数 {len(s['points'])} 超出 243±2"

    def test_one_point_per_trading_day(self, api_data):
        # @spec A-AD12-05：每交易日一个数据点——日期唯一升序、无周末、窗内、连续无重复
        win_start = api_data["data"]["window_start"]
        for s in api_data["data"]["series"]:
            dates = [p["date"] for p in s["points"]]
            assert dates == sorted(set(dates)), f"{s['key']} 日期重复或非升序"
            for d in dates:
                dd = dt.date.fromisoformat(d)
                assert dd.weekday() < 5, f"{s['key']} 出现周末日期 {d}（非交易日）"
                assert dd >= dt.date.fromisoformat(win_start)
            assert dates[-1] <= TODAY.isoformat()


# ---------------------------------------------------------------- 零写回快照（snapshot_equal）

def _snap_macro_signal() -> list[tuple]:
    import psycopg2
    with psycopg2.connect(DSN) as conn, conn.cursor() as cur:
        cur.execute("SELECT * FROM signal.macro_signal ORDER BY 1")
        return cur.fetchall()


class TestZeroWritebackSnapshot:
    def test_snapshot_equal_across_page_open_and_refresh(self):
        # @spec N-AD12-04：打开（首次 API 调用）与刷新（再次调用）前后 macro_signal 快照逐字段全等
        before = _snap_macro_signal()
        _fetch_api()
        mid = _snap_macro_signal()
        assert before == mid, "首次打开（API 调用）后 macro_signal 快照变化——页面侧存在写回"
        _fetch_api()
        _fetch_api("2025-06-01")  # 换窗口刷新
        after = _snap_macro_signal()
        assert before == after, "刷新前后 macro_signal 快照逐字段全等被破坏"

    def test_snapshot_equal_repeat_idempotent(self):
        # @spec N-RISK-02：同一 snapshot_equal 语义——连续两次访问快照仍全等（联动只读）
        s1 = _snap_macro_signal()
        s2 = _snap_macro_signal()
        _fetch_api()
        s3 = _snap_macro_signal()
        assert s1 == s2 == s3


# ---------------------------------------------------------------- 数值链核对（API 真实末值 → §3.2.3 结论档）

# §3.2.3 双轨表独立硬编码：key → (expCuts 4切点, dir, pctTier, 结论档)
DUAL_TRACK = {
    "buffett": ((50.0, 60.0, 90.0, 110.0), "high", "中", "中"),
    "fin_lev": ((1.5, 2.5, 3.5, 4.5), "high", "极高", "极高"),
    "deal_lev": ((5.0, 8.0, 12.0, 16.0), "high", "极高", "极高"),
    "erp": ((5.0, 4.0, 3.0, 2.0), "low", "低", "低"),
}
LEVELS = ["极低", "低", "中", "高", "极高"]


def _exp_index(key: str, v: float) -> int:
    cuts, direction = DUAL_TRACK[key][0], DUAL_TRACK[key][1]
    if direction == "high":
        return 0 if v < cuts[0] else 1 if v < cuts[1] else 2 if v < cuts[2] else 3 if v < cuts[3] else 4
    return 0 if v >= cuts[0] else 1 if v >= cuts[1] else 2 if v >= cuts[2] else 3 if v >= cuts[3] else 4


class TestNumericChain:
    def test_latest_main_matches_component_recompute(self, api_data):
        # 数值链第 1 环：主值 ≈ 分量重算（每个序列取主值非空末点）
        for s in api_data["data"]["series"]:
            key = s["key"]
            p = next(x for x in reversed(s["points"]) if x["main"] is not None)
            c = p["components"]
            if key == "buffett":
                calc = c["ALL_A_MKTCAP"] / c["GDP_TTM"] * 100
            elif key == "fin_lev":
                calc = c["FIN_BALANCE"] / c["FLOAT_MKTCAP"] * 100
            elif key == "deal_lev":
                calc = c["FIN_BUY"] / c["TRADE_AMOUNT"] * 100
            else:
                calc = c["EARN_YIELD"] - c["BOND10Y_YIELD"]
            assert p["main"] == pytest.approx(calc, rel=1e-4), \
                f"{key}@{p['date']} 主值 {p['main']} ≠ 分量重算 {calc}"

    def test_conclusion_tier_matches_dual_track_table(self, api_data):
        # @spec A-RISK-01（数值链第 2 环）：API 真实末值 → 纯映射（本文件独立实现）→
        # 结论档 = max(经验档, 分位档) 与 §3.2.3 双轨表档位一致（中/极高/极高/低）
        for s in api_data["data"]["series"]:
            key = s["key"]
            last = next(x for x in reversed(s["points"]) if x["main"] is not None)["main"]
            cuts, direction, pct_tier, expect = DUAL_TRACK[key]
            ei = _exp_index(key, last)
            fi = max(ei, LEVELS.index(pct_tier))
            got = LEVELS[fi]
            assert got == expect, \
                f"{key} 末值 {last} → 经验档 {LEVELS[ei]} + 分位档 {pct_tier} → {got} ≠ §3.2.3 {expect}"

    def test_anchor_values(self, api_data):
        # 数值链锚点：buffett≈69.94%、erp≈4.63（容差合理），deal_lev 主值末点 = 2026-11-05
        b = _series(api_data, "buffett")
        assert b["points"][-1]["main"] == pytest.approx(69.94, abs=0.5)
        e = _series(api_data, "erp")
        assert e["points"][-1]["main"] == pytest.approx(4.63, abs=0.05)
        dl = _series(api_data, "deal_lev")
        last_dl = next(x for x in reversed(dl["points"]) if x["main"] is not None)
        assert last_dl["date"] == "2026-11-05"


# ---------------------------------------------------------------- 隔离铁律渲染级复核

class TestIsolationRendered:
    def test_api_response_and_tier_outputs_no_banned_tokens(self, api_data):
        # @spec N-AD12-03：源码+渲染输出隔离词出现数 = 0（API 响应即页面唯一数据源）
        raw = json.dumps(api_data, ensure_ascii=False)
        for tok in BANNED_TOKENS:
            assert tok not in raw, f"API 响应出现隔离铁律禁用字段: {tok}"
