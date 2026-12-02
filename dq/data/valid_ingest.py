"""宏观验证层数据入库（G4 / AD-13）。

数据链路：dq.data.valid_collector（NBS 新网关 esData + NBS 新闻稿四类稿）
  → 本模块「映射 + 值域体检」→ market.macro_indicator 幂等 upsert。
R-AD-18（需求文档 §5.9.3）：全部细项（工利润产成品存货/制造业利润、固投基建、
社零汽车类/家电类、工增三大门类、进出口 esData 换源）必须在采集侧补齐映射
并按期落库（24 码，2026-12-02 D1）。
在线采集失败时降级 seed JSON（dq/data/seeds/macro_valid.json，随仓库实采，
仍为旧 16 码；新增 8 码仅在线采集产出）；
值域体检不通过 → 拒绝入库全部（纪律②：宁可缺数不灌错口径）。

入库约定（与 aux_ingest 一致）：freq='M'，val=数值本身（%），yoy 留空；
缺失月跳过，不补零、不前值填充（N-AD13-01）。
"""
from __future__ import annotations

import json
import math
import os

# 采集 key（=indicator_code）→ (indicator_name, unit, source)
VALID_CODE_META: dict[str, tuple[str, str, str]] = {
    "PPI_PROD_YOY":     ("PPI生产资料同比", "%", "nbs"),
    "PPI_LIFE_YOY":     ("PPI生活资料同比", "%", "nbs"),
    "PPI_MINING_YOY":   ("PPI采掘工业同比", "%", "nbs-新闻稿"),
    "PPI_RAWMAT_YOY":   ("PPI原材料工业同比", "%", "nbs-新闻稿"),
    "PPI_PROC_YOY":     ("PPI加工工业同比", "%", "nbs-新闻稿"),
    "IND_PROFIT_YOY":   ("工业企业利润总额累计同比", "%", "nbs"),
    "IND_PROFIT_STOCK": ("工业企业产成品存货同比", "%", "nbs"),
    "IND_PROFIT_MARGIN": ("工业企业营业收入利润率", "%", "nbs-派生"),
    "IND_PROFIT_MFG_YOY": ("制造业利润总额累计同比", "%", "nbs-新闻稿"),
    "FAI_YOY":          ("固定资产投资累计同比", "%", "nbs"),
    "FAI_MFG_YOY":      ("制造业固定资产投资累计同比", "%", "nbs"),
    "FAI_REALTY_YOY":   ("房地产开发投资累计同比", "%", "nbs"),
    "FAI_INFRA_YOY":    ("基础设施投资同比(新闻稿口径)", "%", "nbs-新闻稿"),
    "RETAIL_YOY":       ("社会消费品零售总额同比", "%", "nbs"),
    "RETAIL_GOODS_YOY": ("商品零售同比", "%", "nbs"),
    "RETAIL_CATER_YOY": ("餐饮收入同比", "%", "nbs"),
    "RETAIL_CAR_YOY":   ("限上汽车类零售同比", "%", "nbs-新闻稿"),
    "RETAIL_APPL_YOY":  ("限上家电类零售同比", "%", "nbs-新闻稿"),
    "IND_VA_YOY":       ("规上工业增加值同比", "%", "nbs"),
    "IND_VA_MINING_YOY": ("采矿业增加值同比", "%", "nbs"),
    "IND_VA_MFG_YOY":   ("制造业增加值同比", "%", "nbs"),
    "IND_VA_UTIL_YOY":  ("电力热力燃气及水增加值同比", "%", "nbs"),
    # 进出口同比换源（金十接口已在 akshare 1.20.42 移除）：esData「货物进出口总额」
    # 海关美元计价同比（需求文档 §5.9.3 第 6 项口径）
    "TRADE_EXP_YOY":    ("出口同比(美元计价)", "%", "nbs-esData"),
    "TRADE_IMP_YOY":    ("进口同比(美元计价)", "%", "nbs-esData"),
}

# 值域体检：同比/比率合理区间（%，超界视为口径错误拒写）
# 同比极端值偶发（如 PPI 采掘 27.9%），区间放宽到 [-100, 200]；
# 利润率（营业/收入比）合理区间 [0, 50]。
RANGE_ALL = (-100.0, 200.0)
RANGE_MARGIN = (0.0, 50.0)
DERIVED_KEYS = {"IND_PROFIT_MARGIN"}

SEED_JSON = os.path.join(os.path.dirname(__file__), "seeds", "macro_valid.json")


def load_seed() -> dict[str, dict[str, float]]:
    """读取随仓库分发的实采 seed（近 10 年实采，2026-11-30 NBS+金十）。"""
    with open(SEED_JSON, encoding="utf-8") as f:
        return json.load(f)


def audit_range(data: dict[str, dict[str, float]]) -> list[str]:
    """值域体检：越界 → 返回违例行（拒写全部）。"""
    bad: list[str] = []
    for code, series in data.items():
        lo, hi = RANGE_MARGIN if code in DERIVED_KEYS else RANGE_ALL
        for period, v in series.items():
            if v is None or not math.isfinite(float(v)) or not (lo <= float(v) <= hi):
                bad.append(f"{code}({period}) 值 {v} 越界 [{lo}, {hi}]，疑似口径错误")
    return bad


def data_to_rows(data: dict[str, dict[str, float]], months: int = 120) -> list[dict]:
    """采集帧 → macro_indicator 行（仅 VALID_CODE_META 内的码；缺失月跳过）。

    months：每码保留最近 N 个数据期（升序截取），默认 120（近 10 年）。
    """
    rows: list[dict] = []
    for key, series in data.items():
        meta = VALID_CODE_META.get(key)
        if meta is None:
            continue  # 未登记的码不入库（防上游漂移）
        name, unit, src = meta
        for period in sorted(series)[-months:]:
            v = series[period]
            if v is None or not math.isfinite(float(v)):
                continue  # NaN：真实缺期，跳过不补（N-AD13-01）
            rows.append({
                "indicator_code": key, "freq": "M", "period": period,
                "indicator_name": name, "val": round(float(v), 2),
                "unit": unit, "yoy": None, "source": src,
            })
    return rows
