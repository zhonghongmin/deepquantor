"""宏观验证层六项数据采集（G4 前置 / AD-13 数据支撑区）。

Spec《宏观数据观察页改造Spec-2026.11.28》G4：六项验证层数据源齐备。
需求文档 §5.9.3「采集侧落地硬约束」（R-AD-18）：上表全部细项必须在采集侧补齐
映射并按期落库；基建投资为新闻稿口径、按月度新闻稿解析落库，不得因「目录树无表」
长期空缺；进出口同比按 esData 口径换源——原金十 macro_china_exports_yoy /
macro_china_imports_yoy 已在 akshare 1.20.42 移除（存量停在 2025-07），本版删除
金十调用，改取 esData「货物进出口总额」（海关美元计价同比）。

24 个指标码的采集路径（2026-12-02 目录树 / 新闻稿逐篇实测）：
  NBS 新网关 esData（data.stats.gov.cn 目录树，经 akshare macro_china_nbs_nation）：
    PPI_PROD_YOY / PPI_LIFE_YOY   价格指数>工业生产者出厂价格分类指数>工业生产者
                                  出厂价格指数(上年同月=100) —「生产资料/生活资料」行，
                                  指数-100 转同比
    IND_PROFIT_YOY                工业>工业企业主要经济指标 —「利润总额累计增长(%)」
    IND_PROFIT_STOCK              同表 —「产成品存货增减(%)」。口径：表内「增减(%)」
                                  = 产成品存货本月末 / 上年同期 − 1，即存货存量同比；
                                  该表为全口径规上工业企业，存货仅此一列同比指标（按
                                  表内实际指标取，无「累计值同比」独立列）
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
    IND_VA_MINING_YOY / IND_VA_MFG_YOY / IND_VA_UTIL_YOY
                                  工业>按三大门类分工业增加值增长速度（需求文档 §5.9.3
                                  第 5 项指定表）—「采矿业增加值 / 制造业增加值 /
                                  电力、热力、燃气及水生产和供应业增加值_同比增长(%)」
                                  （当月同比；2026-12-02 实测三行齐备）
    TRADE_EXP_YOY / TRADE_IMP_YOY 对外经济>货物进出口总额（需求文档 §5.9.3 第 6 项
                                  指定口径，海关总署美元计价）
                                  —「出口/进口总值_同比增长(%)」，LAST120 回溯
                                  2016-12 起，2025-08 后缺口期实拉实补，缺失月跳过
                                  不编造
  NBS 新闻稿（stats.gov.cn/sj/zxfb/，复用 aux_collector 抓取解析）：
    PPI_MINING_YOY / PPI_RAWMAT_YOY / PPI_PROC_YOY
                                  工业生产者出厂价格新闻稿附表「采掘/原材料/加工」行，
                                  取同比涨跌幅列（第 2 列，与 CPI 解析取法一致）
    IND_PROFIT_MFG_YOY            工业利润新闻稿正文「制造业实现利润总额 …，增长/下降
                                  X%」。口径：1—N 月累计同比（与 esData
                                  IND_PROFIT_YOY 累计口径一致），period=N 月。esData
                                  目录树无制造业利润表（2026-12-02 实测：「工业企业
                                  主要经济指标」为全口径，无制造业分项行），制造业
                                  口径唯一官方来源为新闻稿正文；正文解析失败该期跳过
    RETAIL_CAR_YOY / RETAIL_APPL_YOY
                                  社零新闻稿附表「限额以上单位商品零售」分类
                                  —「汽车类 / 家用电器和音像器材类」当月同比（附表
                                  列序=当月绝对量/当月同比/累计绝对量/累计同比，取
                                  第 2 列）。esData「国内贸易>限上单位商品零售类值」
                                  节点指标数=0 无数据（2026-12-02 实测），新闻稿为
                                  唯一月度官方来源；1—2 月合并稿无当月列，该期跳过
                                  （禁止以累计同比冒充当月同比）
    FAI_INFRA_YOY                 固定资产投资新闻稿正文「基础设施投资（…）同比
                                  [增长/下降] X%」。口径：新闻稿口径 1—N 月累计同比
                                  （R-AD-18 明确基建为新闻稿口径；2026 年稿附注定义
                                  含电力，历史稿为「不含电力」口径，落库值即新闻稿
                                  原文口径）。正文解析失败该期跳过，允许整序列为空
                                  ——页面侧已有「待发布」空态兜底，宁可缺数不灌错口径

固投「基础设施投资」NBS 月度目录树无对应表（2026-12-02 复核仍无），按 R-AD-18
改为新闻稿正文解析落库（本版已实现，不再空缺）。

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
    # 存货同比：表内「增减(%)」= 本月末 / 上年同期 − 1（存量同比，需求文档第 2 项「产成品存货」）
    "IND_PROFIT_STOCK": (
        "工业>工业企业主要经济指标", "产成品存货增减(%)", False),
    # 工增三大门类（需求文档第 5 项指定表「按三大门类分工业增加值增长速度」，当月同比）
    "IND_VA_MINING_YOY": (
        "工业>按三大门类分工业增加值增长速度", "采矿业增加值_同比增长(%)", False),
    "IND_VA_MFG_YOY": (
        "工业>按三大门类分工业增加值增长速度", "制造业增加值_同比增长(%)", False),
    "IND_VA_UTIL_YOY": (
        "工业>按三大门类分工业增加值增长速度",
        "电力、热力、燃气及水生产和供应业增加值_同比增长(%)", False),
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
    # 进出口同比换源（需求文档第 6 项：esData「货物进出口总额」，海关美元计价；
    # 原金十 macro_china_exports_yoy/imports_yoy 已在 akshare 1.20.42 移除）
    "TRADE_EXP_YOY": (
        "对外经济>货物进出口总额", "出口总值_同比增长(%)", False),
    "TRADE_IMP_YOY": (
        "对外经济>货物进出口总额", "进口总值_同比增长(%)", False),
}

# PPI 新闻稿三大门类行 → 码（附表列序：环比 / 同比 / 累计，取第 2 列 vals[1]）。
# 注意：必须「整行等值」匹配——「其他工业原材料及半成品类」「石油、煤炭及其他燃料
# 加工业」等细分行业行都含「原材料」「加工」子串，子串匹配会污染细项（2026-11-29 实测）。
PPI_SUB_ROWS = {"采掘": "PPI_MINING_YOY", "原材料": "PPI_RAWMAT_YOY", "加工": "PPI_PROC_YOY"}

PPI_TITLE_KW = "工业生产者出厂价格"

# 社零新闻稿分品类行 → 码（附表列序：当月绝对量 / 当月同比 / 累计绝对量 / 累计同比[ / 比重]，
# 取第 2 列 vals[1]=当月同比；须 len(vals)>=4，1—2 月合并稿只有一组列 → 跳过不冒充）。
# 整行等值匹配，防「新能源汽⻋类」等细分行污染（esData「限上单位商品零售类值」
# 节点指标数=0 无数据，2026-12-02 实测，新闻稿附表为唯一月度官方来源）。
RETAIL_SUB_ROWS = {"汽车类": "RETAIL_CAR_YOY", "家用电器和音像器材类": "RETAIL_APPL_YOY"}
RETAIL_TITLE_KW = "社会消费品零售总额"

# 工业利润新闻稿（标题如「2026年1—10月份全国规模以上工业企业利润增长16.0%」）
PROFIT_TITLE_KW = "工业企业利润"
# 正文句式：「制造业实现利润总额 51137.5 亿元，增长 17.5%」/「…下降 14.x%」/「…同比增长 X%」
PROFIT_MFG_RE = re.compile(
    r"制造业实现利润总额[^。；]{0,80}?(?:同比)?(增长|下降)\s*([\d.]+)\s*%")

# 固定资产投资新闻稿（标题如「2026年1—10月份全国固定资产投资基本情况」；
# 须匹配「月份(全国)?固定资产投资」防误吞「民间/房地产开发投资」等稿）
FAI_TITLE_RE = re.compile(r"(\d{4})年[\d—–\-]+\s*月份?\s*(全国)?固定资产投资")
# 正文句式：「基础设施投资（口径详见附注 1 ）同比下降 5.1%」/
#           「基础设施投资（不含电力、热力、燃气及水生产和供应业）同比增长 X%」
FAI_INFRA_RE = re.compile(
    r"基础设施投资(?:（[^）]{0,50}）)?(?:同比)?(增长|下降)\s*([\d.]+)\s*%")

# 新闻稿标题期次：兼容区间稿（2026年1—10月）与单月稿（2026年10月），取截止月
PRESS_MONTH_RE = re.compile(
    r"(\d{4})\s*年\s*(?:(\d{1,2})\s*[—–\-~]\s*(\d{1,2})|(\d{1,2}))\s*月")


def press_period(title: str) -> str | None:
    """新闻稿标题 → 数据期 YYYY-MM（区间稿取截止月；单月稿取该月）。

    工业利润 / 固投稿标题为「YYYY年1—N月」格式，aux_collector.MONTH_RE 只认
    单月「YYYY年N月」会失配，故统一用本函数（PPI/社零单月稿行为不变）。
    """
    m = PRESS_MONTH_RE.search(title or "")
    if not m:
        return None
    end_m = m.group(3) or m.group(4)
    return f"{m.group(1)}-{int(end_m):02d}"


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


def collect_nbs_valid(months: int = 120) -> dict[str, dict[str, float]]:
    """NBS 目录树表采集：{码: {YYYY-MM: 值}}。单表失败抛异常（上层统一降级）。

    默认 months=120（近 10 年）：NBS period=LAST120 档，2026-11-30 实测
    各表可回溯至 2016-11（按行业固投 2018-02 起、货物进出口总额 2016-12 起），
    真实缺期跳过不补。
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


def _parse_press_piece(kind: str, sp) -> dict[str, float]:
    """解析单篇新闻稿 → {码: 同比%}。字段缺失返回 {}（该期跳过，不补零）。

    ppi / retail：取附表行值；profit / fai：取正文句（esData 无表 / 表内无分项行）。
    """
    from .aux_collector import table_rows

    if kind == "profit":
        # 制造业利润总额累计同比：正文句式见 PROFIT_MFG_RE（「下降」记负值）
        m = PROFIT_MFG_RE.search(" ".join(sp.get_text(" ", strip=True).split()))
        if not m:
            return {}
        v = float(m.group(2)) * (1 if m.group(1) == "增长" else -1)
        return {"IND_PROFIT_MFG_YOY": round(v, 2)}
    if kind == "fai":
        # 基建投资累计同比：正文句式见 FAI_INFRA_RE（「下降」记负值）。
        # 解析不稳（改版/限流正文残缺）时返回空集，页面侧空态兜底（R-AD-18 降级口径）
        m = FAI_INFRA_RE.search(" ".join(sp.get_text(" ", strip=True).split()))
        if not m:
            return {}
        v = float(m.group(2)) * (1 if m.group(1) == "增长" else -1)
        return {"FAI_INFRA_YOY": round(v, 2)}

    # ppi / retail：附表解析（命中第一张含特征词的表即止，后续为重复/其他表）
    if kind == "ppi":
        kw, row_map, min_vals = PPI_TITLE_KW, PPI_SUB_ROWS, 2  # 环比/同比/累计，取 vals[1]
    else:  # retail：当月+累计两组列取 vals[1]=当月同比；1—2月合并稿一组列 → 不采
        kw, row_map, min_vals = "汽车类", RETAIL_SUB_ROWS, 4
    for tbl in sp.find_all("table"):
        txt = " ".join(tbl.get_text(" ", strip=True).split())
        if kw not in txt:
            continue
        piece: dict[str, float] = {}
        for label, vals in table_rows(tbl):
            code = row_map.get(label.strip())
            if code is None or len(vals) < min_vals or vals[1] is None:
                continue
            try:
                v = float(vals[1])
            except (TypeError, ValueError):
                continue
            if math.isfinite(v):
                piece[code] = v
        return piece  # 命中特征表即止（行缺失视为该期数据未发布）
    return {}


def collect_press_subs(months: int = 120, max_pages: int = 130) -> dict[str, dict[str, float]]:
    """新闻稿细项采集（一轮翻页解析四类稿）：{码: {YYYY-MM: 同比%}}。

    覆盖码：PPI_MINING/RAWMAT/PROC_YOY（PPI 稿附表）、IND_PROFIT_MFG_YOY（工业
    利润稿正文）、RETAIL_CAR/APPL_YOY（社零稿附表）、FAI_INFRA_YOY（固投稿正文）。
    目录树分行业 PPI 表只有 41 个 GB 行业行、无三大门类聚合行；制造业利润/限上
    分品类/基建在 esData 无对应指标（2026-12-02 实测），历史唯一官方来源是逐月
    新闻稿。策略：从《数据发布》栏目第 0 页起逐页翻，解析每页命中的四类稿；
    当页命中稿最老期 ≤ 目标起始月即停（或翻页上限兜底）。
    每篇之间 sleep 0.15s 限速，降低统计局限流风险（正文/附表不完整时该期跳过、
    不补零）。
    """
    import time as _time

    from .aux_collector import soup, stats_page

    start = _start_month(months)
    out: dict[str, dict[str, float]] = {}
    parsed: set[tuple[str, str]] = set()  # (kind, period) 已解析稿件（同月多稿只取第一篇）
    for i in range(max_pages):
        items = stats_page(i)
        if not items:
            break
        page_hits: dict[str, list[tuple[str, str]]] = {}
        for title, url in items:
            if PPI_TITLE_KW in title:
                kind = "ppi"
            elif RETAIL_TITLE_KW in title:
                kind = "retail"
            elif PROFIT_TITLE_KW in title:
                kind = "profit"
            elif FAI_TITLE_RE.search(title):
                kind = "fai"
            else:
                continue
            period = press_period(title)
            if period:
                page_hits.setdefault(kind, []).append((period, url))
        for kind, hits in page_hits.items():
            for period, url in hits:
                if (kind, period) in parsed or period < start:
                    continue
                parsed.add((kind, period))
                sp = soup(url)
                _time.sleep(0.15)  # 限速：新闻稿逐篇解析，礼貌抓取
                for code, v in _parse_press_piece(kind, sp).items():
                    out.setdefault(code, {}).setdefault(period, v)
        oldest = min((p for hits in page_hits.values() for p, _ in hits), default=None)
        if oldest is not None and oldest <= start:
            break
    return out


def collect_valid(months: int = 120) -> dict[str, dict[str, float]]:
    """两路采集合并（默认近 10 年）；任一路整体失败抛异常（与 aux 模式一致，由 job 降级 seed）。"""
    data = collect_nbs_valid(months)
    data.update(collect_press_subs(months))
    return data
