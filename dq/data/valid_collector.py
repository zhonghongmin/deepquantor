"""宏观验证层六项数据采集（G4 前置 / AD-13 数据支撑区）。

Spec《宏观数据观察页改造Spec-2026.11.28》G4：六项验证层数据源齐备。
本模块只负责取数（官方免费源），映射/体检/落库见 dq.data.valid_ingest。

16 个指标码的采集路径（2026-11-29 逐表实测）：
  NBS 新网关（data.stats.gov.cn 目录树，经 akshare macro_china_nbs_nation）：
    PPI_PROD_YOY / PPI_LIFE_YOY   价格指数>工业生产者出厂价格分类指数>工业生产者
                                  出厂价格指数(上年同月=100) —「生产资料/生活资料」行，
                                  指数-100 转同比
    IND_PROFIT_YOY                工业>工业企业主要经济指标 —「利润总额累计增长(%)」
    IND_PROFIT_MARGIN             同表派生：利润总额_累计值 / 营业收入_累计值 × 100
                                  （营业收入利润率，保留 1 位）
    FAI_YOY                       固定资产投资 (不含农户)>固定资产投资概况
                                  —「固定资产投资额累计增长(%)」
    FAI_MFG_YOY                   …>按行业分固定资产投资增速（2018-）
                                  —「制造业固定资产投资额累计增长(%)」
    FAI_REALTY_YOY                房地产>房地产开发投资情况 —「房地产投资_累计增长(%)」
    RETAIL_YOY                    国内贸易>社会消费品零售总额 —「…_同比增长(%)」
    RETAIL_GOODS_YOY / RETAIL_CATER_YOY
                                  国内贸易>按消费类型分社会消费品零售总额
                                  —「商品零售/餐饮收入_同比增长(%)」
    IND_VA_YOY                    工业>规上工业增加值增长速度 —「规上工业增加值_同比增长(%)」
  NBS 新闻稿（stats.gov.cn/sj/zxfb/，复用 aux_collector 抓取解析）：
    PPI_MINING_YOY / PPI_RAWMAT_YOY / PPI_PROC_YOY
                                  工业生产者出厂价格新闻稿附表「采掘/原材料/加工」行，
                                  取同比涨跌幅列（第 2 列，与 CPI 解析取法一致）
  akshare 金十数据（美元计价年率报告，官方同比口径转载）：
    TRADE_EXP_YOY / TRADE_IMP_YOY macro_china_exports_yoy / macro_china_imports_yoy
                                  —「今值」列；报告期为公布日，数据期=公布日所在月上一月

固投「基础设施投资（不含电力）」为统计局新闻稿口径，NBS 月度目录树无对应表，
本期不采 → FAI_INFRA_YOY 落库为空集，页面按「待发布」展示（纪律：宁可缺数不灌错口径）。

所有值均为同比/比率（%），落 macro_indicator.val（yoy 留空）；缺失月跳过，不补零。
"""
from __future__ import annotations

import math
import re

# ---------------------------------------------------------------- NBS 目录树表

# key(VALID_KEY) → (NBS 目录树 path, 行名候选, minus100)
# 值域语义：全部为 %（同比 / 累计同比 / 营业收入利润率）
NBS_VALID_TABLES: dict[str, tuple[str, str | list[str], bool]] = {
    "PPI_PROD_YOY": (
        "价格指数>工业生产者出厂价格分类指数>工业生产者出厂价格指数 (上年同月=100)",
        "生产资料工业生产者出厂价格指数(上年同月=100)", True),
    "PPI_LIFE_YOY": (
        "价格指数>工业生产者出厂价格分类指数>工业生产者出厂价格指数 (上年同月=100)",
        "生活资料工业生产者出厂价格指数(上年同月=100)", True),
    "IND_PROFIT_YOY": (
        "工业>工业企业主要经济指标", "利润总额累计增长(%)", False),
    "FAI_YOY": (
        "固定资产投资 (不含农户)>固定资产投资概况", "固定资产投资额累计增长(%)", False),
    "FAI_MFG_YOY": (
        "固定资产投资 (不含农户)>按行业分固定资产投资增速（2018-）",
        "制造业固定资产投资额累计增长(%)", False),
    "FAI_REALTY_YOY": (
        "房地产>房地产开发投资情况", "房地产投资_累计增长(%)", False),
    "RETAIL_YOY": (
        "国内贸易>社会消费品零售总额", "社会消费品零售总额_同比增长(%)", False),
    "RETAIL_GOODS_YOY": (
        "国内贸易>按消费类型分社会消费品零售总额", "商品零售_同比增长(%)", False),
    "RETAIL_CATER_YOY": (
        "国内贸易>按消费类型分社会消费品零售总额", "餐饮收入_同比增长(%)", False),
    "IND_VA_YOY": (
        "工业>规上工业增加值增长速度", "规上工业增加值_同比增长(%)", False),
}

# PPI 新闻稿三大门类行 → 码（附表列序：环比 / 同比 / 累计，取第 2 列 vals[1]）。
# 注意：必须「整行等值」匹配——「其他工业原材料及半成品类」「石油、煤炭及其他燃料
# 加工业」等细分行业行都含「原材料」「加工」子串，子串匹配会污染细项（2026-11-29 实测）。
PPI_SUB_ROWS = {"采掘": "PPI_MINING_YOY", "原材料": "PPI_RAWMAT_YOY", "加工": "PPI_PROC_YOY"}

PPI_TITLE_KW = "工业生产者出厂价格"


def collect_nbs_valid(months: int = 120) -> dict[str, dict[str, float]]:
    """NBS 目录树表采集：{码: {YYYY-MM: 值}}。单表失败抛异常（上层统一降级）。

    默认 months=120（近 10 年）：NBS period=LAST120 档，2026-11-30 实测
    各表可回溯至 2016-11（按行业固投 2018-02 起），真实缺期跳过不补。
    """
    from .aux_collector import nbs_fetch, nbs_period, norm_cn_month

    months_set = set()  # 由首张表的列名确定有效期窗口
    out: dict[str, dict[str, float]] = {}
    period = nbs_period(months)
    for key, (path, row_label, minus100) in NBS_VALID_TABLES.items():
        df = nbs_fetch(path, period)
        if df is None or getattr(df, "empty", True):
            continue
        if not months_set:
            for col in df.columns:
                mo = norm_cn_month(str(col))
                if mo:
                    months_set.add(mo)
        rows = row_label if isinstance(row_label, list) else [row_label]
        hit = next((r for r in rows if r in df.index), None)
        if hit is None:
            continue
        series: dict[str, float] = {}
        for col in df.columns:
            mo = norm_cn_month(str(col))
            if mo not in months_set:
                continue
            try:
                v = float(df.at[hit, col])
            except (TypeError, ValueError):
                continue
            if not math.isfinite(v):
                continue  # NaN/inf：NBS 1-2 月合并发布等真实缺期，跳过不补
            if minus100:
                v = round(v - 100, 2)
            series[mo] = v
        if series:
            out[key] = series

    # ---- IND_PROFIT_MARGIN 派生：营业收入利润率 = 利润总额_累计值 / 营业收入_累计值 × 100
    #      （同一张「工业企业主要经济指标」表两行相除，非官方直发列；r_=0 或非有限数跳过）----
    profit_path = NBS_VALID_TABLES["IND_PROFIT_YOY"][0]
    pdf = nbs_fetch(profit_path, period)
    if pdf is not None and not getattr(pdf, "empty", True):
        p_row = next((r for r in pdf.index if str(r).startswith("利润总额_累计值")), None)
        r_row = next((r for r in pdf.index if str(r).startswith("营业收入_累计值")), None)
        if p_row is not None and r_row is not None:
            margin: dict[str, float] = {}
            for col in pdf.columns:
                mo = norm_cn_month(str(col))
                if mo not in months_set:
                    continue
                try:
                    pv = float(pdf.at[p_row, col])
                    rv = float(pdf.at[r_row, col])
                except (TypeError, ValueError):
                    continue
                if not math.isfinite(pv) or not math.isfinite(rv) or rv == 0:
                    continue
                margin[mo] = round(pv / rv * 100, 1)
            if margin:
                out["IND_PROFIT_MARGIN"] = margin
    return out


def _start_month(months: int) -> str:
    """当月回推 months-1 个月 → 起始数据期 YYYY-MM（含）。"""
    import datetime as _dt

    d = _dt.date.today().replace(day=1)
    y, m = d.year, d.month
    for _ in range(months - 1):
        m -= 1
        if m == 0:
            y, m = y - 1, 12
    return f"{y}-{m:02d}"


def collect_ppi_subs(months: int = 120, max_pages: int = 130) -> dict[str, dict[str, float]]:
    """PPI 新闻稿三大门类细项：{码: {YYYY-MM: 同比%}}，默认回溯近 N 期（约 10 年）。

    目录树分行业 PPI 表只有 41 个 GB 行业行、无三大门类聚合行（2026-11-30 实测），
    历史唯一官方来源是逐月新闻稿附表。策略：从《数据发布》栏目第 0 页起逐页翻，
    解析每页命中的 PPI 稿；当页内最老一篇 ≤ 目标起始月即停（或翻页上限兜底）。
    每篇之间 sleep 0.15s 限速，降低统计局限流风险（正文不完整时该期跳过、不补零）。
    """
    import time as _time

    from .aux_collector import MONTH_RE, soup, stats_page, table_rows

    start = _start_month(months)
    out: dict[str, dict[str, float]] = {}
    parsed: set[str] = set()  # 已解析稿件期（同月多稿只取第一篇）
    for i in range(max_pages):
        items = stats_page(i)
        if not items:
            break
        page_ppi: list[tuple[str, str]] = []
        for title, url in items:
            if PPI_TITLE_KW not in title:
                continue
            m = MONTH_RE.search(title)
            if not m:
                continue
            page_ppi.append((f"{m.group(1)}-{int(m.group(2)):02d}", url))
        for period, url in page_ppi:
            if period in parsed or period < start:
                continue
            parsed.add(period)
            sp = soup(url)
            _time.sleep(0.15)  # 限速：新闻稿逐篇解析约 120 次，礼貌抓取
            for tbl in sp.find_all("table"):
                txt = " ".join(tbl.get_text(" ", strip=True).split())
                if "采掘" not in txt:
                    continue
                for label, vals in table_rows(tbl):
                    code = PPI_SUB_ROWS.get(label.strip())
                    if code is None or len(vals) < 2 or vals[1] is None:
                        continue
                    try:
                        sv = float(vals[1])
                    except (TypeError, ValueError):
                        continue
                    if not math.isfinite(sv):
                        continue
                    out.setdefault(code, {}).setdefault(period, sv)
                break  # 命中第一张含三大门类的附表即可
        oldest = min((p for p, _ in page_ppi), default=None)
        if oldest is not None and oldest <= start:
            break
    return out


def collect_trade_yoy(max_keep: int = 120) -> dict[str, dict[str, float]]:
    """进出口同比（金十美元年率报告）：{码: {YYYY-MM: %}}。

    报告期=公布日，数据期=公布日所在月的上一月（例：2025-08-07 报告 → 2025-07 同比）。
    「今值」为空视为未发布，跳过（不取预测值/前值）。接口返回全历史，
    默认保留最近 120 期（约 10 年）。
    """
    import akshare as ak

    def prev_month(dstr: str) -> str:
        """YYYY-MM-DD → 上一月 YYYY-MM。"""
        y, m = int(dstr[:4]), int(dstr[5:7])
        return f"{y - 1}-12" if m == 1 else f"{y}-{m - 1:02d}"

    out: dict[str, dict[str, float]] = {}
    fns = {"TRADE_EXP_YOY": ak.macro_china_exports_yoy, "TRADE_IMP_YOY": ak.macro_china_imports_yoy}
    for code, fn in fns.items():
        df = fn()
        if df is None or getattr(df, "empty", True):
            continue
        series: dict[str, float] = {}
        for _, r in df.iterrows():
            d = str(r.get("日期", "")).strip()
            v = r.get("今值")
            if not re.match(r"\d{4}-\d{2}-\d{2}", d) or v is None:
                continue
            try:
                fv = float(v)
            except (TypeError, ValueError):
                continue
            if not math.isfinite(fv):
                continue  # 「今值」为 NaN 视为未发布，不取预测值/前值
            series[prev_month(d[:10])] = fv  # 报告月 → 数据月（上一月）
        # 同一数据期取最后一条（重发修正），保留最近 max_keep 期
        keep = dict(sorted(series.items())[-max_keep:])
        if keep:
            out[code] = keep
    return out


def collect_valid(months: int = 120) -> dict[str, dict[str, float]]:
    """三路采集合并（默认近 10 年）；任一路整体失败抛异常（与 aux 模式一致，由 job 降级 seed）。"""
    data = collect_nbs_valid(months)
    data.update(collect_ppi_subs())
    data.update(collect_trade_yoy(max_keep=months))
    return data
