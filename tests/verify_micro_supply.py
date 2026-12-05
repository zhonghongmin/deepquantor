"""MI-07 微观数据页数据供给 · Verifier 独立验证（非 Coder 测试，验收依据）。

断言来源：spec.yaml 派生封闭命题（/workspace/.dev-loop/micro_clauses.json）+ Spec MD §3 数据契约
+ 《数据策略总文档》§3.2.3 口径源。双路核对：HTTP API（http://127.0.0.1:3000）× PG 实库直查。

命题映射：
  A-MI07-01  四类观测各返回近 1 年日频序列（API 轴 243±2 点；实库四主码 freq='D' 数据在窗）
  A-MI07-02  主值与分量字段名与契约一致（§3.2.3 四类 key 与分量白名单，测试内独立硬编码）
  A-MI07-03  每序列含 data_as_of 且不等于 now()（= 库内涉及码最新期，非请求日）
  A-MI07-04  降级项带 degraded_dims 且不补零（降级计数可复算 + 缺数位 null 非零）
  A-MI07-05  抽 3 个数据项，API 期次与库内逐项一致（主值 + 分量逐值比对）
  N-MI07-01  缺序列返回空态而非裸空数组（构造无数据窗口）
  N-AD12-03  宏观隔离铁律：API 响应与 micro.ts/route.ts 源码不含 equity_weight/asset_alloc/weight
  补充口径   数值合理性：比值可由分量重算复现；§3.2.3 锚点核对

注：A-MI07-02~05 / N-MI07-01 在 spec.yaml 中无决议来源（weak），按 dq-dev-loop Verifier 规则
不进本期验收，本文件作为补充口径验证，结论在报告中单列。
"""
from __future__ import annotations

import datetime as dt
import json
import os
import re
import urllib.request

import pytest

# ---------------------------------------------------------------- 环境与工具

API_BASE = os.environ.get("DQ_WEB_BASE", "http://127.0.0.1:3000")
DSN = os.environ.get("DATABASE_URL", "postgresql://postgres@127.0.0.1:5432/deepquantor")
RUN_ID = "micro-real-20261203151920"  # 本期 Coder 交付落库批次（口径核对用）
WEB_ROOT = os.path.join(os.path.dirname(__file__), "..", "services", "web", "src")

# 契约白名单（独立硬编码自 Spec MD §3 + §3.2.3，不 import 实现侧常量，防实现漂移）
CONTRACT: dict[str, tuple[str, tuple[str, ...]]] = {
    "buffett": ("BUFFETT_RATIO", ("ALL_A_MKTCAP", "GDP_TTM")),
    "fin_lev": ("FIN_LEV_RATIO", ("FIN_BALANCE", "FLOAT_MKTCAP")),
    "deal_lev": ("DEAL_LEV_RATIO", ("FIN_BUY", "TRADE_AMOUNT")),
    "erp": ("ERP_SPREAD", ("EARN_YIELD", "BOND10Y_YIELD")),
}
CONTRACT_UNITS = {"buffett": "%", "fin_lev": "%", "deal_lev": "%", "erp": "pct"}
ALL_CODES = {c for main, comps in CONTRACT.values() for c in (main,) + comps}
BANNED_TOKENS = ("equity_weight", "asset_alloc", "weight")  # 隔离铁律（含子串）


def _db():
    import psycopg2

    return psycopg2.connect(DSN)


def _fetch_api(window_start: str | None = None) -> dict:
    url = API_BASE + "/api/micro/observations"
    if window_start:
        url += f"?window_start={window_start}"
    with urllib.request.urlopen(url, timeout=30) as resp:
        assert resp.status == 200, f"API HTTP {resp.status}"
        return json.loads(resp.read().decode("utf-8"))


def _series(data: dict, key: str) -> dict:
    return next(s for s in data["data"]["series"] if s["key"] == key)


@pytest.fixture(scope="module")
def api_data() -> dict:
    """默认窗口（近 1 自然年）的 API 响应。"""
    return _fetch_api()


@pytest.fixture(scope="module")
def db_rows() -> dict[str, dict[str, float]]:
    """库内直查：与供给查询同窗（freq='D'，12 码）→ {code: {period: val}}（仅非空 val）。"""
    win = (dt.date.today() - dt.timedelta(days=365)).isoformat()
    with _db() as conn, conn.cursor() as cur:
        cur.execute(
            "SELECT indicator_code, period, val FROM market.macro_indicator "
            "WHERE freq='D' AND indicator_code = ANY(%s) AND period >= %s "
            "ORDER BY indicator_code, period",
            (sorted(ALL_CODES), win),
        )
        out: dict[str, dict[str, float]] = {}
        for code, period, val in cur.fetchall():
            if val is None:
                continue
            out.setdefault(code, {})[str(period)] = float(val)
    return out


def _check_series_contract(data: dict) -> None:
    """A-MI07-02 检查逻辑（独立函数，供本文件测试与有效性闸门复用）。"""
    assert data["code"] == 0 and data["message"] == "ok", "信封契约 {code,message,data}"
    body = data["data"]
    assert set(body.keys()) >= {"available", "window_start", "series"}
    assert [s["key"] for s in body["series"]] == list(CONTRACT), "四类 key 与契约一致"
    for s in body["series"]:
        main, comps = CONTRACT[s["key"]]
        assert set(s.keys()) == {
            "key", "name", "unit", "available", "data_as_of", "degraded_dims", "points",
        }, f"{s['key']} series 字段白名单"
        assert s["unit"] == CONTRACT_UNITS[s["key"]]
        assert s["available"] is True
        for p in s["points"]:
            assert set(p.keys()) == {"date", "main", "components"}, "point 字段白名单"
            assert set(p["components"].keys()) == set(comps), \
                f"{s['key']} 分量字段与契约不一致: {set(p['components'].keys())} != {set(comps)}"


def _check_no_zero_fill(data: dict) -> None:
    """A-MI07-04 检查逻辑：缺数位必须为 null（非 0、非外推），非空值 > 0。"""
    for s in data["data"]["series"]:
        for p in s["points"]:
            vals = [p["main"], *p["components"].values()]
            for v in vals:
                assert v is None or v > 0, \
                    f"{s['key']}@{p['date']} 出现 {v!r}（缺数应 null 不补零）"


# ---------------------------------------------------------------- A-MI07-01

class TestAmi0701YearWindow:
    """四类观测各返回近 1 年日频序列（API 轴 243±2 点）× 实库双路核对。"""

    def test_api_four_series_axis_243(self, api_data):
        # @spec A-MI07-01
        _check_series_contract(api_data)
        today = dt.date.today()
        win_start = dt.date.fromisoformat(api_data["data"]["window_start"])
        assert (today - win_start).days == 365, "窗口 = 近 1 自然年"
        for s in api_data["data"]["series"]:
            pts = s["points"]
            assert 241 <= len(pts) <= 245, f"{s['key']} 点数 {len(pts)} 超出 243±2"
            dates = [p["date"] for p in pts]
            assert dates == sorted(set(dates)), f"{s['key']} 日期升序且无重复（日频每交易日一点）"
            assert dt.date.fromisoformat(dates[0]) >= win_start
            assert dt.date.fromisoformat(dates[-1]) <= today

    def test_db_dual_path_four_main_codes(self, db_rows):
        # @spec A-MI07-01
        win_start = (dt.date.today() - dt.timedelta(days=365)).isoformat()
        with _db() as conn, conn.cursor() as cur:
            cur.execute(
                "SELECT indicator_code, count(DISTINCT period), min(period), max(period) "
                "FROM market.macro_indicator WHERE freq='D' AND indicator_code = ANY(%s) "
                "AND period >= %s GROUP BY indicator_code",
                (sorted(ALL_CODES), win_start),
            )
            stats = {r[0]: (r[1], str(r[2]), str(r[3])) for r in cur.fetchall()}
        for key, (main, _comps) in CONTRACT.items():
            assert main in stats, f"{key} 主值 {main} 实库无 freq='D' 数据"
            n, lo, hi = stats[main]
            # 缺数留痕允许（如两融深市频控末端缺数、北交所回溯起点），
            # 但主序列主体必须在窗且时点新鲜（末端 35 日内有真实数据）
            assert n >= 220, f"{main} 窗内仅 {n} 期（<220，序列主体缺失）"
            assert lo >= win_start and hi >= (dt.date.today() - dt.timedelta(days=35)).isoformat(), \
                f"{main} 数据窗 [{lo},{hi}] 异常"


# ---------------------------------------------------------------- A-MI07-02

class TestAmi0702ContractWhitelist:
    def test_api_whitelist(self, api_data):
        # @spec A-MI07-02（弱断言，补充口径）
        _check_series_contract(api_data)

    def test_db_codes_exist_with_freq_d(self, db_rows):
        # @spec A-MI07-02（弱断言，补充口径）
        missing = ALL_CODES - set(db_rows)
        assert not missing, f"契约 12 码中实库缺 {sorted(missing)}"


# ---------------------------------------------------------------- A-MI07-03

class TestAmi0703DataAsOf:
    def test_api_as_of_from_db_not_now(self, api_data, db_rows):
        # @spec A-MI07-03（弱断言，补充口径）
        today = dt.date.today().isoformat()
        for s in api_data["data"]["series"]:
            assert s["data_as_of"] is not None, f"{s['key']} 缺 data_as_of"
            assert re.fullmatch(r"\d{4}-\d{2}-\d{2}", s["data_as_of"] or "")
            # 数据时点 = 库内该类涉及码最新期（缺数语义下主值或分量最大期），
            # 证明取自落库数据而非 now()
            involved = [CONTRACT[s["key"]][0], *CONTRACT[s["key"]][1]]
            db_max = max(max(db_rows[c]) for c in involved if c in db_rows)
            assert s["data_as_of"] == db_max, \
                f"{s['key']} data_as_of={s['data_as_of']} != 库内最新期 {db_max}"
            # 不等于 now()：当库内数据非当日落库时，时点不得冒充请求日
            main = CONTRACT[s["key"]][0]
            if main in db_rows and max(db_rows[main]) < today:
                assert s["data_as_of"] != today, f"{s['key']} data_as_of 用了 now()"


# ---------------------------------------------------------------- A-MI07-04

class TestAmi0704Degraded:
    def test_api_degraded_dims_and_no_zero(self, api_data, db_rows):
        # @spec A-MI07-04（弱断言，补充口径）
        _check_no_zero_fill(api_data)
        for s in api_data["data"]["series"]:
            involved = [CONTRACT[s["key"]][0], *CONTRACT[s["key"]][1]]
            # degraded_dims 计数可复算：声明 "X 缺数 N/M 日" 须与 API 点轴逐码实际缺数一致
            declared: dict[str, int] = {}
            for d in s["degraded_dims"]:
                m = re.fullmatch(r"(\S+) 缺数 (\d+)/(\d+) 日", d)
                assert m, f"degraded_dims 格式异常: {d}"
                code, n, total = m.group(1), int(m.group(2)), int(m.group(3))
                assert code in involved, f"degraded_dims 引用非契约码 {code}"
                declared[code] = n
                assert total == len(s["points"]), f"{code} 分母 {total} != 轴长 {len(s['points'])}"
            for code in involved:
                if code not in db_rows:
                    actual = len(s["points"])
                else:
                    axis = {p["date"] for p in s["points"]}
                    actual = len(axis - set(db_rows[code]))
                expect = declared.get(code, 0)
                assert expect == actual, \
                    f"{code} 缺数声明 {expect} != 实际 {actual}（降级留痕失真）"
            # 无降级 ⇔ degraded_dims 为空数组
            if not declared:
                assert s["degraded_dims"] == [], f"{s['key']} 无缺数却报降级"

    def test_null_means_db_row_absent(self, api_data, db_rows):
        # @spec A-MI07-04（弱断言，补充口径）：API null 位在库内确无该行（不补零不外推）
        checked = 0
        for s in api_data["data"]["series"]:
            main, comps = CONTRACT[s["key"]]
            for p in s["points"]:
                cell = [(main, p["main"])] + list(p["components"].items())
                for code, v in cell:
                    if v is None:
                        assert code not in db_rows or p["date"] not in db_rows[code], \
                            f"{s['key']}@{p['date']} {code} 库内有值 API 却为 null"
                        checked += 1
                if checked >= 25:
                    break
            if checked >= 25:
                break
        assert checked > 0, "样本期内应存在缺数位（本期 buffett/fin_lev/deal_lev 均有留痕）"

    def test_constructed_future_window_empty_state(self):
        # @spec A-MI07-04（弱断言，补充口径）+ N-MI07-01：构造缺数场景（窗口推至无数据区间）
        data = _fetch_api("2030-01-01")
        assert data["code"] == 0
        body = data["data"]
        assert len(body["series"]) == 4, "缺序列仍须返回 4 个空态对象而非裸空数组"
        for s in body["series"]:
            assert s["available"] is False
            assert s["points"] == []
            assert s["data_as_of"] is None, "无数据不得编造时点"
            assert s["degraded_dims"] == ["全程缺数（库内无该类观测）"]


# ---------------------------------------------------------------- A-MI07-05

class TestAmi0705SampleItems:
    SAMPLES = [  # (series_key, 日期)：跨三类抽 3 项 + 1 个分量
        ("buffett", "2026-06-15"),
        ("deal_lev", "2026-03-10"),
        ("erp", "2026-09-30"),
    ]
    COMPONENT_SAMPLE = ("buffett", "GDP_TTM", "2026-06-15")

    def test_api_period_value_equals_db(self, api_data, db_rows):
        # @spec A-MI07-05（弱断言，补充口径）
        for key, date in self.SAMPLES:
            s = _series(api_data, key)
            p = next((x for x in s["points"] if x["date"] == date), None)
            assert p is not None, f"{key} 缺期次 {date}（页面期次不全）"
            main = CONTRACT[key][0]
            assert p["main"] is not None, f"{key}@{date} 主值空态，无法抽样比对"
            assert p["main"] == pytest.approx(db_rows[main][date], abs=1e-9), \
                f"{key}@{date}: API {p['main']} vs 库内 {db_rows[main][date]}"

        skey, code, date = self.COMPONENT_SAMPLE
        p = next(x for x in _series(api_data, skey)["points"] if x["date"] == date)
        assert p["components"][code] == pytest.approx(db_rows[code][date], abs=1e-9), \
            f"分量 {code}@{date}: API vs 库内不一致"


# ---------------------------------------------------------------- N-MI07-01

class TestNmi0701MissingSeries:
    def test_future_window_not_bare_empty(self):
        # @spec N-MI07-01（弱断言，补充口径）：构造不存在的序列场景 → 空态对象而非空数组
        data = _fetch_api("2030-01-01")
        body = data["data"]
        assert body["series"] != [] and len(body["series"]) == 4
        for s in body["series"]:
            assert s["available"] is False
            assert s["degraded_dims"], "空态须带说明（空态与数据时点而非裸数组）"
        # 缺序列的空态说明与可用的 data_as_of=null 并存（不得伪造时点）
        fin = next(s for s in body["series"] if s["key"] == "fin_lev")
        assert fin["data_as_of"] is None


# ---------------------------------------------------------------- N-AD12-03（eligible）

class TestNad1203Isolation:
    def test_api_response_no_macro_fields(self, api_data):
        # @spec N-AD12-03：宏观隔离铁律（D-25）——API 响应不得出现 equity_weight/asset_alloc/weight
        raw = json.dumps(api_data, ensure_ascii=False)
        for tok in BANNED_TOKENS:
            assert tok not in raw, f"API 响应出现隔离铁律禁用字段: {tok}"

    def test_source_no_macro_fields(self):
        # @spec N-AD12-03：micro.ts / route.ts 源码 grep 级核对
        files = [
            os.path.join(WEB_ROOT, "services", "micro.ts"),
            os.path.join(WEB_ROOT, "app", "api", "micro", "observations", "route.ts"),
        ]
        for fp in files:
            with open(fp, encoding="utf-8") as f:
                text = f.read()
            for tok in BANNED_TOKENS:
                assert tok not in text, f"{os.path.basename(fp)} 出现隔离铁律禁用字段: {tok}"


# ---------------------------------------------------------------- 数值合理性（补充口径，不绑 spec ID）

class TestNumericSanity:
    DATES = ["2026-03-10", "2026-06-15", "2026-09-30"]

    def test_ratio_recomputable_from_components(self, api_data):
        """抽 3 个日期：主值 ≈ 分量重算（§3.2.3 计算式）。"""
        for date in self.DATES:
            cap = _series(api_data, "buffett")
            p = next(x for x in cap["points"] if x["date"] == date)
            assert p["main"] == pytest.approx(
                p["components"]["ALL_A_MKTCAP"] / p["components"]["GDP_TTM"] * 100, rel=1e-4
            ), f"BUFFETT_RATIO@{date} 与分量重算不符"

            dl = _series(api_data, "deal_lev")
            p2 = next(x for x in dl["points"] if x["date"] == date)
            assert p2["main"] == pytest.approx(
                p2["components"]["FIN_BUY"] / p2["components"]["TRADE_AMOUNT"] * 100, rel=1e-4
            ), f"DEAL_LEV_RATIO@{date} 与分量重算不符"

            er = _series(api_data, "erp")
            p3 = next(x for x in er["points"] if x["date"] == date)
            assert p3["main"] == pytest.approx(
                p3["components"]["EARN_YIELD"] - p3["components"]["BOND10Y_YIELD"], abs=1e-6
            ), f"ERP_SPREAD@{date} 与分量重算不符"

    def test_anchor_20261202(self, api_data):
        """§3.2.3 锚点：巴菲特 ~69.56%、股债性价比 ~4.63 @2026-12-02 附近。

        成交杠杆锚点 10.35% 因两融主值末端缺数（止于 2026-11-05）无法在 12-02 直接核对，
        以分量重算一致性 + 11-05 值复核替代（见报告说明）。
        """
        b = _series(api_data, "buffett")
        pb = next(x for x in b["points"] if x["date"] == "2026-12-02")
        assert pb["main"] == pytest.approx(69.56, abs=1.0), f"巴菲特锚点偏差过大: {pb['main']}"

        e = _series(api_data, "erp")
        pe = next(x for x in e["points"] if x["date"] == "2026-12-02")
        assert pe["main"] == pytest.approx(4.63, abs=0.05), f"股债性价比锚点偏差过大: {pe['main']}"

        dl = _series(api_data, "deal_lev")
        pdl = next(x for x in dl["points"] if x["date"] == "2026-11-05")
        assert pdl["main"] == pytest.approx(
            pdl["components"]["FIN_BUY"] / pdl["components"]["TRADE_AMOUNT"] * 100, rel=1e-4
        )
