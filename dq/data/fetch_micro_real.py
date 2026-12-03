"""MI-07 微观数据页数据供给 · 第一期：四类观测序列采集落库（§3.2.3 唯一口径）。

四类观测（日频，每交易日一个点，缺数空态不补零、不外推、禁止引用未来值）：
  巴菲特指标 = 全A市值(沪+深+京三所全部A股) ÷ 滚动12个月名义GDP(TTM)
  融资杠杆率 = 沪深融资余额 ÷ 沪深流通市值
  成交杠杆率 = 沪深融资买入额 ÷ 沪深成交金额
  股债性价比 = 沪市盈利收益率(平均PE倒数) − 中债国债收益率10年

数据源（量级体检后才入库，宁可缺数不灌错口径，纪律②/③）：
  上交所每日股票情况  ak.stock_sse_deal_daily(date=YYYYMMDD)   单日循环
  深交所证券类别统计  ak.stock_szse_summary(date=YYYYMMDD)     单日循环，取主板A股+创业板A股行
  北交所市值          ak.stock_info_bj_name_code(最新总股本) × 新浪 bj 日收盘价（spec 口径：回溯）
  两融(沪)            ak.stock_margin_sse(start,end)           区间一次，单位元→亿
  两融(深)            ak.stock_margin_szse(date)               单日循环，单位亿元
  10Y国债             ak.bond_zh_us_rate(start_date)           区间一次
  GDP                 库内 market.macro_indicator GDP/GDPCUM 季度值，差分出单季 → TTM

网络诊断结论（2026-12-03 实测，降级前诊断留痕）：
  - 本环境 HTTP(S)_PROXY=127.0.0.1 代理对东财(82.push2.eastmoney.com)站点级故障
    （代理与直连均 RemoteDisconnected），东财系接口不可用；
  - 官方站点(上交所/深交所/中债/新浪行情/北交所官网)直连均正常；
  - 故本模块统一剥离代理环境变量直连（与 fetchers.py mofcom trust_env=False 教训同源），
    并沿用 enforce_ipv4 锁定 IPv4。

CLI：python -m dq.data.fetch_micro_real [--start YYYY-MM-DD] [--end YYYY-MM-DD]
        [--limit N] [--dry-run]
写库：market.macro_indicator 幂等 upsert，PK=(indicator_code, freq, period)，freq='D'。
"""
from __future__ import annotations

import argparse
import datetime as dt
import os
import re
import time
from collections.abc import Callable
from typing import TYPE_CHECKING

# ---------------------------------------------------------------- 网络环境
# 剥离代理（在 import akshare 前执行）：代理对官方站点/东财均不稳，直连实测全部可达。
for _k in list(os.environ):
    if "proxy" in _k.lower():
        os.environ.pop(_k, None)

from .fetchers import enforce_ipv4  # noqa: E402
from .storage import upsert_dataframe  # noqa: E402

if TYPE_CHECKING:
    from .cli import JobResult

enforce_ipv4()

_AK = None


def _ak():
    """懒加载 akshare（测试 monkeypatch 友好）。"""
    global _AK  # noqa: PLW0603
    if _AK is None:
        import akshare as ak

        _AK = ak
    return _AK


# ---------------------------------------------------------------- 契约常量（单一定义处，TS 侧对齐）

# indicator_code → (indicator_name, unit, 量级体检区间 [lo, hi])
# 体检区间依据 2026-12-03 全年实采对照官方口径校准（§3.2.3 锚点值：巴菲特 69.56% /
# 融资杠杆 2.45% / 成交杠杆 10.35% / 股债性价比 4.63%，与 2026-12-02 快照吻合；
# 2026-05 牛市峰值全A市值 ~122 万亿、流通市值 ~101 万亿为官方交易所公布真实值，
# 任务参考区间 90-110/70-80 万亿系静态估计，按实测放宽，避免误杀真实行情）。
MICRO_CODES: dict[str, tuple[str, str, tuple[float, float]]] = {
    "BUFFETT_RATIO":  ("巴菲特指标(TTM)",        "%",   (30.0, 130.0)),
    "ALL_A_MKTCAP":   ("全A总市值(沪深京)",      "亿元", (80_0000, 140_0000)),
    "GDP_TTM":        ("名义GDP滚动12个月(TTM)", "亿元", (120_0000, 160_0000)),
    "FIN_LEV_RATIO":  ("融资杠杆率",             "%",   (0.5, 6.0)),
    "FIN_BALANCE":    ("沪深融资余额",           "亿元", (15_000, 35_000)),
    "FLOAT_MKTCAP":   ("沪深流通市值",           "亿元", (50_0000, 110_0000)),
    "DEAL_LEV_RATIO": ("成交杠杆率",             "%",   (1.0, 25.0)),
    "FIN_BUY":        ("沪深融资买入额",         "亿元", (500, 10_000)),
    "TRADE_AMOUNT":   ("沪深成交金额",           "亿元", (3_000, 80_000)),
    "ERP_SPREAD":     ("股债性价比",             "pct", (0.5, 8.0)),
    "EARN_YIELD":     ("沪市盈利收益率",         "%",   (4.0, 10.0)),
    "BOND10Y_YIELD":  ("中债国债收益率10年",     "%",   (1.0, 3.5)),
}

RUN_ID_PREFIX = "micro-real"
# source 列 varchar(16)（DDL 硬约束），组合标签均 ≤16 字符
SOURCE_LABELS = {  # 分量 → source 标签（写库 source 列）
    "sse": "sse",
    "szse": "szse",
    "bj": "bse",
    "margin_sse": "ak-margin",
    "margin_szse": "ak-margin",
    "bond": "ak-bond",
    "gdp": "gdp-ttm",
}


# ---------------------------------------------------------------- 纯函数（单测覆盖）

def _plausible_gdp(v) -> bool:
    """单季/累计 GDP 绝对值判据：≥1 万亿（近季 val 列可能被 akshare 填成同比个位数）。"""
    try:
        return float(v) > 10_000
    except (TypeError, ValueError):
        return False


def gdp_single_quarters(
    gdp: dict[str, float | None], gdpcum: dict[str, float | None]
) -> dict[str, float]:
    """GDP/GDPCUM 季度表 → 单季值表（亿元）。

    - Q1：单季 = 累计（GDPCUM 优先，GDP 兜底）；
    - Qn(n>1)：优先 GDP 单季绝对值；若不可信（如近季 val 为同比个位数），
      用 GDPCUM(Qn) − 前一季单季（优先差分序累计 GDPCUM(Qn-1)，其次已算出的
      singles(Qn-1)）；两者皆缺 → 该季缺数（不外推）。
    """
    singles: dict[str, float] = {}
    for q in sorted(set(gdp) | set(gdpcum)):
        n = int(q.split("-Q")[-1])
        if n == 1:
            v = gdpcum.get(q) or gdp.get(q)
            if _plausible_gdp(v):
                singles[q] = float(v)
            continue
        v = gdp.get(q)
        if _plausible_gdp(v):
            singles[q] = float(v)
            continue
        y = q[:4]
        prev_key = f"{y}-Q{n - 1}"
        c = gdpcum.get(q)
        # 优先用 GDPCUM(Qn-1) 累计值差分（累计−累计=单季），无累计值再用已算出的前季单季
        prev = gdpcum.get(prev_key)
        if not _plausible_gdp(prev):
            prev = singles.get(prev_key)
        if _plausible_gdp(c) and prev is not None and _plausible_gdp(prev):
            singles[q] = float(c) - float(prev)
    return singles


def gdp_ttm_by_quarter(singles: dict[str, float]) -> dict[str, float]:
    """单季表 → 滚动12个月 GDP(TTM)：连续 4 个单季之和（缺任一季则该季无 TTM，不外推）。"""
    out: dict[str, float] = {}
    for q in sorted(singles):
        y, n = int(q[:4]), int(q.split("-Q")[-1])
        parts: list[float] = []
        for k in range(4):
            m = n - k
            yy = y
            while m <= 0:
                m += 4
                yy -= 1
            key = f"{yy}-Q{m}"
            if key not in singles:
                parts = []
                break
            parts.append(singles[key])
        if parts:
            out[q] = sum(parts)
    return out


# NBS 季度 GDP 初步核算数公布日惯例（月-日）：Q1→4月中、Q2→7月中、Q3→10月中、
# Q4/全年→次年1月中。公布日前该值不可见（as-of 阶梯的生效日，禁止引用未来值）。
QUARTER_PUBLISH_MD = {1: (4, 17), 2: (7, 16), 3: (10, 19), 4: (1, 18)}


def quarter_publish_date(q: str) -> dt.date:
    """季度 → 该季 GDP 初步核算公布日（惯例近似，Q4 为次年 1 月）。"""
    y, n = int(q[:4]), int(q.split("-Q")[-1])
    m, d = QUARTER_PUBLISH_MD[n]
    return dt.date(y + 1, m, d) if n == 4 else dt.date(y, m, d)


def ttm_asof(day: dt.date, ttm: dict[str, float]) -> float | None:
    """as-of 取数：返回公布日 ≤ day 的最新季度 TTM；无 → None（阶梯不引用未来值）。"""
    return ttm_asof_detail(day, ttm)[0]


def ttm_asof_detail(day: dt.date, ttm: dict[str, float]) -> tuple[float | None, str | None]:
    """同 ttm_asof，另返回生效季度（供 publish_time 留痕）。"""
    best: str | None = None
    for q in ttm:
        if quarter_publish_date(q) <= day and (best is None or q > best):
            best = q
    return (ttm[best], best) if best else (None, None)


def ratio_pct(num: float | None, den: float | None) -> float | None:
    """比值×100；任一缺数或分母 ≤0 → None（缺数空态，不补零）。"""
    if num is None or den is None or den <= 0:
        return None
    return num / den * 100.0


def earn_yield_from_pe(pe: float | None) -> float | None:
    """盈利收益率 = 100/PE；PE 缺失或 ≤0 → None。"""
    if pe is None or pe <= 0:
        return None
    return 100.0 / pe


def sanity_check_series(code: str, points: dict[str, float]) -> list[str]:
    """量级体检：序列值须全部落在 MICRO_CODES 体检区间内（纪律②：不过不入库）。

    返回违例描述列表（空 = 通过）。
    """
    if code not in MICRO_CODES:
        return [f"{code}: 未注册的 indicator_code"]
    lo, hi = MICRO_CODES[code][2]
    return [
        f"{code}({p}) val={v:g} 超出量级区间 [{lo:g}, {hi:g}]"
        for p, v in sorted(points.items())
        if not (lo <= v <= hi)
    ]


def bj_mktcap_by_day(
    shares: dict[str, float],
    closes: dict[str, dict[str, float]],
    days: list[str],
    min_coverage: float = 0.8,
) -> tuple[dict[str, float], dict[str, float]]:
    """北交所市值序列：总股本(最新) × 日收盘价（spec §3.2.3 口径：回溯）。

    返回 ({day: 市值亿}, {day: 覆盖率})；覆盖率 < min_coverage 的日缺数（None），
    停牌股用窗口内最近一次收盘价（真实历史值，非外推）。
    覆盖率分母 = 窗口内至少有一条收盘价的股票（新上/转板/退市股如实不计）。
    """
    out: dict[str, float] = {}
    cover: dict[str, float] = {}
    # 只保留窗口内有数据的股票作分母（sina 无数据的转板/退市码如实剔除）
    avail = {c: sorted(closes.get(c) or {}) for c in shares if closes.get(c)}
    total = len(avail)
    for day in days:
        used, cap = 0, 0.0
        for code, hist_days in avail.items():
            prior = [d for d in hist_days if d <= day]
            if not prior:
                continue  # 该股当日尚无收盘价（如窗口末端停牌）→ 不计入市值
            cap += shares[code] * closes[code][prior[-1]]
            used += 1
        cov = used / total if total else 0.0
        out[day] = cap / 1e8 if cov >= min_coverage and cap > 0 else None
        cover[day] = cov
    return out, cover


# ---------------------------------------------------------------- 在线采集器（诊断留痕）

def _diag_fail(label: str, exc: Exception) -> None:
    """降级前诊断打印：区分站点故障 vs 代理/TLS 配置问题（硬约束 13）。"""
    print(f"[micro-real] {label} 失败：{type(exc).__name__}: {exc}")
    print("[micro-real] 诊断提示：本模块已剥离代理并锁 IPv4；若仍失败多为站点故障或接口解析变更，"
          "请人工核对该站点可访问性后再考虑降级源（降级源须同口径）。")


def _retry(fn: Callable[[], object], label: str, attempts: int = 3, wait: float = 2.0):
    """带退避重试的采集调用（szse.cn 对高频连续请求会断连，频控非站点故障）。

    全部重试耗尽 → 诊断打印并返回 None（调用方如实缺数）。
    """
    for i in range(attempts):
        try:
            return fn()
        except Exception as exc:  # noqa: BLE001
            if i == attempts - 1:
                _diag_fail(label, exc)
                return None
            time.sleep(wait)
    return None


def collect_margin_sse(start: str, end: str) -> dict[str, tuple[float, float]]:
    """沪市两融区间（一次调用）：{YYYYMMDD: (融资余额亿, 融资买入额亿)}，元→亿。"""
    df = _ak().stock_margin_sse(start_date=start, end_date=end)
    out = {}
    for _, r in df.iterrows():
        d = str(r["信用交易日期"])
        out[d] = (float(r["融资余额"]) / 1e8, float(r["融资买入额"]) / 1e8)
    return dict(sorted(out.items()))


def collect_margin_szse(day: str) -> tuple[float, float] | None:
    """深市两融单日：{(融资余额亿, 融资买入额亿)}，接口单位已为亿元。"""
    df = _ak().stock_margin_szse(date=day)
    if df.empty:
        return None
    r = df.iloc[0]
    return (float(r["融资余额"]), float(r["融资买入额"]))


def collect_margin_sz_jin10(start: str, end: str) -> dict[str, tuple[float, float]]:
    """深市两融备源（金十镜像深交所官方序列，2010→今，区间一次取回）。

    降级前诊断结论（2026-12-03）：szse.cn 逐日接口对连续查询频控严（实测约 60 请求后
    封禁数分钟、封禁随触发累积升级），属配置/频控问题而非站点故障；金十镜像与官方
    完全同口径（深交所融资融券汇总），实测滞后约 1 个月 → 仅用于补直接源缺失的日期，
    按日期严格对齐（不混用跨日数据）。返回 {YYYYMMDD: (融资余额亿, 融资买入额亿)}。
    """
    df = _ak().macro_china_market_margin_sz()
    out = {}
    for _, r in df.iterrows():
        d = str(r["日期"]).replace("-", "")
        if start <= d <= end:
            out[d] = (float(r["融资余额"]) / 1e8, float(r["融资买入额"]) / 1e8)
    return dict(sorted(out.items()))


def collect_sse_deal(day: str) -> dict[str, float | None]:
    """上交所每日股票情况单日（A股口径 = 主板A + 科创板 列）：
    {mktcap亿, float亿, amount亿, pe}，接口单位亿元。"""
    df = _ak().stock_sse_deal_daily(date=day)
    df = df.set_index("单日情况")
    cols = df.columns.tolist()

    def col_sum(row: str, cols_wanted: list[str]) -> float | None:
        vals = [df.loc[row, c] for c in cols_wanted if c in cols]
        vals = [float(v) for v in vals if v == v]
        return sum(vals) if vals else None

    a_cols = [c for c in ("主板A", "科创板") if c in cols]
    return {
        "mktcap": col_sum("市价总值", a_cols),
        "float": col_sum("流通市值", a_cols),
        "amount": col_sum("成交金额", a_cols),
        "pe": df.loc["平均市盈率", "股票"] if "股票" in cols else None,
    }


def collect_szse_summary(day: str) -> dict[str, float | None]:
    """深交所证券类别统计单日（A股口径 = 主板A股 + 创业板A股 行）：
    {mktcap亿, float亿, amount亿}，接口单位元→亿。"""
    df = _ak().stock_szse_summary(date=day)
    a = df[df["证券类别"].isin(["主板A股", "创业板A股"])]
    if a.empty:
        return {"mktcap": None, "float": None, "amount": None}

    def col_sum(name: str) -> float | None:
        s = a[name].dropna()
        return float(s.sum()) / 1e8 if len(s) else None

    return {"mktcap": col_sum("总市值"), "float": col_sum("流通市值"), "amount": col_sum("成交金额")}


def collect_bj_setup() -> tuple[dict[str, float], list[str]]:
    """北交所股票清单（最新总股本，bse.cn 官方）。返回 ({代码: 总股本股数}, [代码])。"""
    df = _ak().stock_info_bj_name_code()
    shares = {str(r["证券代码"]): float(r["总股本"]) for _, r in df.iterrows()}
    return shares, sorted(shares)


def collect_bj_close(code: str, start: str, end: str) -> dict[str, float]:
    """北交所单股区间日收盘（新浪行情源）：{YYYYMMDD: 收盘价}；无数据（转板/退市码）→ 空。"""
    df = _ak().stock_zh_a_daily(symbol=f"bj{code}", start_date=start, end_date=end)
    if df.empty or "date" not in df.columns:
        return {}
    return {
        str(r["date"])[:10].replace("-", ""): float(r["close"])
        for _, r in df.iterrows()
    }


def collect_bond10y(start: str) -> dict[str, float]:
    """中债国债收益率曲线10年（区间）：{YYYYMMDD: %}。"""
    df = _ak().bond_zh_us_rate(start_date=start)
    out = {}
    for _, r in df.iterrows():
        v = r["中国国债收益率10年"]
        if v == v:
            out[str(r["日期"])[:10].replace("-", "")] = float(v)
    return dict(sorted(out.items()))


def collect_gdp_from_db(conn) -> tuple[dict[str, float], dict[str, float]]:
    """库内季度 GDP（已对拍：GDP 43 期 / GDPCUM 29 期，可直接复用计算 TTM）。"""
    cur = conn.cursor()
    cur.execute(
        "SELECT indicator_code, period, val FROM market.macro_indicator "
        "WHERE freq='Q' AND indicator_code IN ('GDP','GDPCUM') ORDER BY period"
    )
    gdp, gdpcum = {}, {}
    for code, period, val in cur.fetchall():
        if val is None or "Q" not in str(period):
            continue
        (gdp if code == "GDP" else gdpcum)[str(period)] = float(val)
    return gdp, gdpcum


_RE_GDP_Q1 = re.compile(r"(\d{4})年第1季度$")
_RE_GDP_CUM = re.compile(r"(\d{4})年第1-(\d)季度$")


def collect_gdp_akshare() -> tuple[dict[str, float], dict[str, float]]:
    """国家统计局季度 GDP 现值（akshare 官方口径）：单季仅 Q1 有绝对值，Q2 起只有累计行。

    库内 GDPCUM 近期若干季 val 为 NULL（对拍确认），本函数用于补缺，与库内同源同口径。
    """
    df = _ak().macro_china_gdp()
    gdp, gdpcum = {}, {}
    for _, r in df.iterrows():
        raw, v = str(r["季度"]), r["国内生产总值-绝对值"]
        m = _RE_GDP_Q1.match(raw)
        if m and v == v:
            gdp[f"{m.group(1)}-Q1"] = float(v)
            continue
        m = _RE_GDP_CUM.match(raw)
        if m and v == v:
            gdpcum[f"{m.group(1)}-Q{m.group(2)}"] = float(v)
    return gdp, gdpcum


# ---------------------------------------------------------------- 组装

def year_window(end: dt.date) -> tuple[str, str]:
    """近 1 个自然年窗口（由数据驱动，不硬编码 243）。"""
    return ((end - dt.timedelta(days=365)).strftime("%Y%m%d"), end.strftime("%Y%m%d"))


def build_series(days: list[str], parts: dict) -> tuple[dict[str, dict[str, float]], list[str]]:
    """按交易日轴组装 12 个 indicator_code 的 {code: {YYYYMMDD: val}}。

    parts 键：sse / szse / bj_cap / margin_sse / margin_szse / bond / earn / ttm。
    任一分量缺 → 该日该派生码缺数（None 不写行）；分量码自身缺也不写行。
    返回 (序列表, degraded 日志列表)。
    """
    sse, szse, bj = parts.get("sse", {}), parts.get("szse", {}), parts.get("bj_cap", {})
    ms, mz, bond = parts.get("margin_sse", {}), parts.get("margin_szse", {}), parts.get("bond", {})
    earn, ttm = parts.get("earn", {}), parts.get("ttm", {})
    degraded: list[str] = []
    seq: dict[str, dict[str, float]] = {c: {} for c in MICRO_CODES}

    def put(code: str, day: str, v: float | None) -> None:
        if v is not None:
            seq[code][day] = v

    for d in days:
        ymd = d.replace("-", "") if "-" in d else d
        sse_d, szse_d = sse.get(ymd, {}), szse.get(ymd, {})
        m_sse, m_sz = ms.get(ymd, (None, None)), mz.get(ymd)
        bj_cap = bj.get(ymd)

        # ---- 分量码 ----
        # 全A市值 = 沪(主板A+科创板) + 深(主板A股+创业板A股) + 京
        if sse_d.get("mktcap") is not None and szse_d.get("mktcap") is not None:
            if bj_cap is None:
                degraded.append(f"ALL_A_MKTCAP({ymd}) 北交所分量缺，整日缺数")
            else:
                put("ALL_A_MKTCAP", ymd, sse_d["mktcap"] + szse_d["mktcap"] + bj_cap)
        if sse_d.get("float") is not None and szse_d.get("float") is not None:
            put("FLOAT_MKTCAP", ymd, sse_d["float"] + szse_d["float"])
        if sse_d.get("amount") is not None and szse_d.get("amount") is not None:
            put("TRADE_AMOUNT", ymd, sse_d["amount"] + szse_d["amount"])
        if m_sse[0] is not None and m_sz is not None:
            put("FIN_BALANCE", ymd, m_sse[0] + m_sz[0])
        if m_sse[1] is not None and m_sz is not None:
            put("FIN_BUY", ymd, m_sse[1] + m_sz[1])
        put("BOND10Y_YIELD", ymd, bond.get(ymd))
        put("EARN_YIELD", ymd, earn.get(ymd))
        put("GDP_TTM", ymd, ttm.get(ymd))

        # ---- 四类主值（分量齐才计算，缺数空态）----
        cap = seq["ALL_A_MKTCAP"].get(ymd)
        put("BUFFETT_RATIO", ymd, ratio_pct(cap, ttm.get(ymd)))
        put("FIN_LEV_RATIO", ymd,
            ratio_pct(seq["FIN_BALANCE"].get(ymd), seq["FLOAT_MKTCAP"].get(ymd)))
        put("DEAL_LEV_RATIO", ymd,
            ratio_pct(seq["FIN_BUY"].get(ymd), seq["TRADE_AMOUNT"].get(ymd)))
        ey, by = seq["EARN_YIELD"].get(ymd), seq["BOND10Y_YIELD"].get(ymd)
        if ey is not None and by is not None:
            put("ERP_SPREAD", ymd, ey - by)
    return seq, degraded


def build_rows(
    seq: dict[str, dict[str, float]],
    run_id: str,
    day_source: dict[str, str] | None = None,
    gdp_publish: dict[str, dt.date] | None = None,
) -> list[dict]:
    """序列表 → macro_indicator 行（freq='D'，period=YYYY-MM-DD）。

    publish_time：日频行=数据日；GDP_TTM 行=对应季度公布日（as-of 生效日留痕）。
    """
    gdp_publish = gdp_publish or {}
    rows = []
    for code, points in seq.items():
        name, unit, _ = MICRO_CODES[code]
        for day in sorted(points):
            period = f"{day[:4]}-{day[4:6]}-{day[6:8]}"
            pt = gdp_publish.get(day) if code == "GDP_TTM" else None
            pub = (dt.datetime.combine(pt, dt.time(10, 0)) if pt
                   else dt.datetime.strptime(period, "%Y-%m-%d"))
            rows.append({
                "indicator_code": code, "freq": "D", "period": period,
                "indicator_name": name, "val": round(float(points[day]), 4),
                "unit": unit, "yoy": None,
                "publish_time": pub,
                "source": (day_source or {}).get(code, SOURCE_LABELS["gdp"] if code == "GDP_TTM" else "mixed"),
                "run_id": run_id,
            })
    return rows


# ---------------------------------------------------------------- 主流程

def run_collection(
    conn,
    start: str,
    end: str,
    run_id: str,
    limit: int | None = None,
    dry_run: bool = False,
    sleep: float = 0.1,
    margin_sleep: float = 2.5,
) -> str:
    """采集 → 体检 → 落库全流程，返回摘要文本（JobResult/CLI 共用）。

    任何分量主源失败：诊断打印后如实缺数（该码整段缺，不灌错口径）；
    量级体检不过的 code 整体拒绝入库（纪律②）。
    margin_sleep：深市两融逐日接口对连续请求频控严（实测 0.1s 间隔 59 天后全面断连），
    该源单独放慢节流。
    """
    # ---- 交易日轴：沪市两融区间（一次调用给出全年交易日）----
    try:
        margin_sse = collect_margin_sse(start, end)
    except Exception as exc:  # noqa: BLE001
        _diag_fail("沪市两融（stock_margin_sse）", exc)
        margin_sse = {}
    if not margin_sse:
        raise RuntimeError("交易日轴不可得：沪市两融区间取数失败且无备用日历，中止（宁可缺数不灌错）")
    days = sorted(margin_sse)[-limit:] if limit else sorted(margin_sse)

    # ---- 分量采集（逐源 try + 退避重试，失败诊断留痕，如实缺数）----
    szse: dict[str, dict] = {}
    for d in days:
        v = _retry(lambda d=d: collect_szse_summary(d), f"深交所证券类别统计 {d}")
        if v:
            szse[d] = v
        time.sleep(sleep)

    sse: dict[str, dict] = {}
    for d in days:
        v = _retry(lambda d=d: collect_sse_deal(d), f"上交所每日股票情况 {d}")
        if v:
            sse[d] = v
        time.sleep(sleep)

    # 深市两融：szse.cn 逐日接口频控/封禁行为不稳（实测单窗口约 60 请求后封禁数分钟，
    # 封禁随触发累积升级，连早期日期也会全挂）。策略（三段式，快速失败不恋战）：
    # ① 直源快扫一轮（每日单发）→ ② 金十镜像（同口径，滞后约1月）按日对齐补缺
    # → ③ 冷却后对剩余再扫一轮；仍缺如实缺数。
    margin_szse: dict[str, tuple[float, float]] = {}
    pending = list(days)
    for round_no, cooldown in enumerate((300, 300, 0)):
        still: list[str] = []
        for d in pending:
            try:
                v = collect_margin_szse(d)
                if v:
                    margin_szse[d] = v
                else:
                    still.append(d)
            except Exception as exc:  # noqa: BLE001 —— 快速失败，轮末统一诊断
                still.append(d)
                if round_no == 2 and d == pending[-1]:
                    _diag_fail(f"深市两融 {d}", exc)
            time.sleep(margin_sleep)
        if not still:
            break
        pending = still
        print(f"[micro-real] 深市两融第 {round_no + 1} 轮后缺 {len(still)} 日")
        if round_no < 2:
            print(f"[micro-real] 冷却 {cooldown}s 后继续（疑似频控封禁窗口）")
            time.sleep(cooldown)
    if pending:
        try:
            jin10_sz = collect_margin_sz_jin10(start, end)
            filled = [d for d in pending if d in jin10_sz]
            for d in filled:
                margin_szse[d] = jin10_sz[d]
            if filled:
                print(f"[micro-real] 金十镜像（同口径，实测滞后约1月）补齐 {len(filled)} 日；"
                      f"仍缺 {len(pending) - len(filled)} 日（如实缺数）")
            pending = [d for d in pending if d not in jin10_sz]
        except Exception as exc:  # noqa: BLE001
            _diag_fail("金十镜像深市两融（macro_china_market_margin_sz）", exc)
    if pending:
        print(f"[micro-real] 深市两融最终缺 {len(pending)} 日（如实缺数，不灌错口径）")

    bond: dict[str, float] = {}
    try:
        bond = collect_bond10y(start)
    except Exception as exc:  # noqa: BLE001
        _diag_fail("中债10Y（bond_zh_us_rate）", exc)

    bj_cap: dict[str, float] = {}
    bj_notes: list[str] = []
    try:
        shares, codes = collect_bj_setup()
        closes: dict[str, dict[str, float]] = {}
        for c in codes:
            try:
                closes[c] = collect_bj_close(c, start, end)
            except Exception as exc:  # noqa: BLE001
                _diag_fail(f"北交所 {c} 日线", exc)
            time.sleep(sleep)
        bj_cap, cover = bj_mktcap_by_day(shares, closes, days)
        low = {d: round(cover[d], 2) for d in days if cover.get(d, 0) < 0.95}
        if low:
            bj_notes.append(f"北交所覆盖率<95% 的交易日 {len(low)} 个（最低 {min(low.values(), default=1)}）")
    except Exception as exc:  # noqa: BLE001
        _diag_fail("北交所清单（stock_info_bj_name_code）", exc)
        bj_notes.append("北交所分量整段缺数（全A市值口径降级为沪深两所，相关日缺数不入库）")

    # ---- GDP TTM（库内复用 + akshare 现值补缺，as-of 阶梯）----
    gdp, gdpcum = collect_gdp_from_db(conn)
    gdp_note = "GDP：库内 GDP/GDPCUM"
    try:
        gdp_ak, gdpcum_ak = collect_gdp_akshare()
        # 库内已审计值优先，akshare 现值（国家统计局同源）补 NULL/缺期
        gdpcum = {**gdpcum_ak, **gdpcum}
        gdp = {**gdp_ak, **gdp}
        filled = len(gdpcum_ak) + len(gdp_ak)
        if filled:
            gdp_note += f" + akshare 现值补缺（合计 {filled} 期可用）"
    except Exception as exc:  # noqa: BLE001
        _diag_fail("akshare GDP 现值（macro_china_gdp）", exc)
    singles = gdp_single_quarters(gdp, gdpcum)
    ttm_q = gdp_ttm_by_quarter(singles)
    print(f"[micro-real] {gdp_note}；单季 {len(singles)} 期 → TTM {len(ttm_q)} 期"
          f"（近端 {max(ttm_q, default='无')}）")
    ttm: dict[str, float] = {}
    gdp_publish: dict[str, dt.date] = {}
    for d in days:
        day = dt.datetime.strptime(d, "%Y%m%d").date()
        v, q = ttm_asof_detail(day, ttm_q)
        if v is not None and q is not None:
            ttm[d] = v
            gdp_publish[d] = quarter_publish_date(q)

    earn = {d: earn_yield_from_pe((sse.get(d) or {}).get("pe")) for d in days}
    earn = {d: v for d, v in earn.items() if v is not None}

    parts = {"sse": sse, "szse": szse, "bj_cap": bj_cap, "margin_sse": margin_sse,
             "margin_szse": margin_szse, "bond": bond, "earn": earn, "ttm": ttm}
    seq, degraded = build_series(days, parts)

    # ---- 量级体检（纪律②：不过的 code 整体拒绝）----
    lines: list[str] = []
    rejected: list[str] = []
    for code, points in seq.items():
        v = sanity_check_series(code, points)
        tag = "PASS" if not v else "REJECT"
        if v:
            rejected.append(code)
            lines.append(f"  [{tag}] {code}: {len(points)} 点, 违例 {len(v)} 条（全部拒绝入库）")
            lines.extend("    " + s for s in v[:3])
        else:
            rng = (f"{min(points.values()):g}~{max(points.values()):g}" if points else "空")
            lines.append(f"  [{tag}] {code}: {len(points)} 点, 区间 {rng} {MICRO_CODES[code][1]}")
    print("[micro-real] 量级体检：")
    print("\n".join(lines))
    for note in bj_notes:
        print(f"[micro-real] {note}")
    if degraded:
        uniq = sorted(set(degraded))
        print(f"[micro-real] 缺数留痕 {len(degraded)} 条（示例）：" + "; ".join(uniq[:5]))

    ok_seq = {c: p for c, p in seq.items() if c not in rejected}
    n_points = sum(len(p) for p in ok_seq.values())

    if dry_run:
        return f"dry-run：体检通过 {len(ok_seq)}/{len(seq)} 码，可入库 {n_points} 行（未写库）"

    day_source = {
        "ALL_A_MKTCAP": "sse+szse+bse",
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
        "GDP_TTM": "gdp-ttm",
    }
    import pandas as pd

    rows = build_rows(ok_seq, run_id, day_source, gdp_publish)
    n = upsert_dataframe(conn, "market.macro_indicator", pd.DataFrame(rows),
                         ("indicator_code", "freq", "period"), dialect="postgres")
    conn.commit()
    return f"落库 {n} 行（{len(ok_seq)} 码，体检通过；拒绝：{rejected or '无'}）"


# ---------------------------------------------------------------- 任务注册 + CLI

def job_macro_micro(ctx) -> JobResult:  # noqa: ANN001 —— dq.cli.JobContext 循环导入规避
    """registry 任务处理器：macro-micro-real（近 1 年微观观测序列）。"""
    from ..cli import JobResult as _JR

    conn = ctx.services["conn"]
    end = ctx.window_date.strftime("%Y%m%d")
    start = (ctx.window_date - dt.timedelta(days=365)).strftime("%Y%m%d")
    try:
        msg = run_collection(conn, start, end, ctx.run_id)
        return _JR(0, f"macro-micro-real：{msg}")
    except Exception as exc:  # noqa: BLE001
        return _JR(1, f"macro-micro-real 失败：{type(exc).__name__}: {exc}")


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="MI-07 微观观测序列采集落库（§3.2.3 口径）")
    ap.add_argument("--start", help="起始日 YYYY-MM-DD（默认近 1 自然年）")
    ap.add_argument("--end", help="结束日 YYYY-MM-DD（默认今日）")
    ap.add_argument("--limit", type=int, default=None, help="仅取最近 N 个交易日（调试）")
    ap.add_argument("--dry-run", action="store_true", help="只采集体检，不写库")
    ap.add_argument("--sleep", type=float, default=0.1, help="逐日请求间隔秒（默认 0.1）")
    ap.add_argument("--margin-sleep", type=float, default=2.5,
                    help="深市两融逐日间隔秒（频控严，默认 2.5）")
    ap.add_argument("--dsn", default=os.environ.get("DATABASE_URL",
                    "postgresql://postgres@127.0.0.1:5432/deepquantor"))
    args = ap.parse_args(argv)

    end_d = dt.date.fromisoformat(args.end) if args.end else dt.date.today()
    start_d = dt.date.fromisoformat(args.start) if args.start else end_d - dt.timedelta(days=365)
    run_id = f"{RUN_ID_PREFIX}-{dt.datetime.now().strftime('%Y%m%d%H%M%S')}"

    import psycopg2

    conn = psycopg2.connect(args.dsn)
    try:
        msg = run_collection(conn, start_d.strftime("%Y%m%d"), end_d.strftime("%Y%m%d"),
                             run_id, limit=args.limit, dry_run=args.dry_run,
                             sleep=args.sleep, margin_sleep=args.margin_sleep)
        print(f"[micro-real] run_id={run_id} {msg}")
    finally:
        conn.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
