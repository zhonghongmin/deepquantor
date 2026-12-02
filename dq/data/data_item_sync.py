"""task.data_item 同步种子（AD-02 数据管理页「数据项」Tab 种子源）。

职责：从 market.macro_indicator 实库聚合全部已接入指标码，幂等 upsert 到
task.data_item，让数据项 Tab 不再空白。全部字段来自实库真实聚合（rows /
latest_period / last_fetch_at）与采集代码侧真实归属（job_code / api），
不造任何数（硬约束）。

幂等规则（§4.5 ⑥：名称可改是用户权利，编码不可变；删除判引用只走 data_item.id）：
- 按 id（=indicator_code）upsert；
- 已有行【不改 name】：用户在管理页改过的名称不被同步覆盖；
- 其余列每次同步刷新（freq / factor_layer / api / publish_slot / job_code /
  rows / latest_period / gap_periods / last_fetch_at / status）。

发布时点出处：
- 验证层 6 项：需求文档 P10 §5.9.3 六项数据源表（2026-11-30 实测校正列）；
- 主指标：国家统计局统计发布日程惯例 + 指派口径（PMI 次月 1 日、CPI/PPI
  次月 9 日、进出口次月 7 日、金融数据 11–15 日、经济数据 15–19 日）；
- gap 计算用「发布区间尾日」口径（确定已发布才算预期期，偏保守不误报）。
"""
from __future__ import annotations

import datetime as dt

# ---- 采集管线归属（按采集代码真实接线，非臆测）----
# macro-indicators：dq/data/fetchers.py MACRO_REGISTRY（DL-01 批量采集）
#                   + TSF_STOCK 派生锚（jobs_macro.macro_indicators 收尾 build_tsf_stock_rows）
# macro-aux：dq/data/aux_ingest.py AUX_CODE_MAP（9 辅助码；PMI_NM 主链已覆盖，归 macro-indicators）
# macro-valid：dq/data/valid_ingest.py VALID_CODE_META（24 验证层码）

JOB_OF: dict[str, str] = {}
# macro-indicators 主链（MACRO_REGISTRY 13 码）+ TSF_STOCK 派生
_MACRO_INDICATORS = frozenset({
    "PMI", "PMI_NM", "CPI", "PPI", "M0", "M1", "M2", "GDP", "GDPCUM",
    "EXP_USD", "IMP_USD", "CREDIT", "TSF", "TSF_STOCK",
})
for _c in _MACRO_INDICATORS:
    JOB_OF[_c] = "macro-indicators"

# macro-aux 辅助码（AUX_CODE_MAP 9 码，PMI_NM 归主链不重复计）
_AUX_CODES = frozenset({
    "PMI_PROD", "PMI_ORDER", "PMI_EXP", "CPI_CORE", "CPI_FOOD",
    "CRED_GOV_YOY", "CRED_HH_YOY", "CRED_ENT_YOY",
})
for _c in _AUX_CODES:
    JOB_OF[_c] = "macro-aux"

# macro-valid 验证层码（VALID_CODE_META 24 码）
_VALID_CODES = frozenset({
    "PPI_PROD_YOY", "PPI_LIFE_YOY", "PPI_MINING_YOY", "PPI_RAWMAT_YOY",
    "PPI_PROC_YOY", "IND_PROFIT_YOY", "IND_PROFIT_STOCK", "IND_PROFIT_MARGIN",
    "IND_PROFIT_MFG_YOY", "FAI_YOY", "FAI_MFG_YOY", "FAI_REALTY_YOY",
    "FAI_INFRA_YOY", "RETAIL_YOY", "RETAIL_GOODS_YOY", "RETAIL_CATER_YOY",
    "RETAIL_CAR_YOY", "RETAIL_APPL_YOY", "IND_VA_YOY", "IND_VA_MINING_YOY",
    "IND_VA_MFG_YOY", "IND_VA_UTIL_YOY", "TRADE_EXP_YOY", "TRADE_IMP_YOY",
})
for _c in _VALID_CODES:
    JOB_OF[_c] = "macro-valid"

# ---- 发布时点（publish_slot 文本，gap 计算用区间尾日）----
# (publish_slot 文本, 区间尾日 day-of-month)
_SLOT_PMI = ("次月 1 日", 1)                    # NBS PMI 月末发布惯例（指派口径：次月 1 日）
_SLOT_CPI = ("次月 9 日", 9)                    # NBS CPI/PPI 发布日程（指派口径）
_SLOT_TRADE = ("次月 7 日", 7)                  # 需求文档 §5.9.3 第 6 项（进出口，esData 口径）
_SLOT_FIN = ("次月 11–15 日", 15)               # 央行金融数据发布窗口（指派口径：11–15 日）
_SLOT_ECO = ("次月 15–19 日", 19)               # 需求文档 §5.9.3（固投/社零/工增）
_SLOT_PPI_DET = ("次月 9–10 日", 10)            # 需求文档 §5.9.3 第 1 项
_SLOT_PROFIT = ("次月 27 日", 27)               # 需求文档 §5.9.3 第 2 项
_SLOT_GDP = ("季后首月 15–17 日", 17)           # NBS GDP 季后首月中旬发布惯例

PUBLISH_META: dict[str, tuple[str, int]] = {
    # 主链 14 码
    "PMI": _SLOT_PMI, "PMI_NM": _SLOT_PMI,
    "CPI": _SLOT_CPI, "PPI": _SLOT_CPI,
    "M0": _SLOT_FIN, "M1": _SLOT_FIN, "M2": _SLOT_FIN,
    "CREDIT": _SLOT_FIN, "TSF": _SLOT_FIN, "TSF_STOCK": _SLOT_FIN,
    "EXP_USD": _SLOT_TRADE, "IMP_USD": _SLOT_TRADE,
    "GDP": _SLOT_GDP, "GDPCUM": _SLOT_GDP,
    # macro-aux 8 码
    "PMI_PROD": _SLOT_PMI, "PMI_ORDER": _SLOT_PMI, "PMI_EXP": _SLOT_PMI,
    "CPI_CORE": _SLOT_CPI, "CPI_FOOD": _SLOT_CPI,
    "CRED_GOV_YOY": _SLOT_FIN, "CRED_HH_YOY": _SLOT_FIN, "CRED_ENT_YOY": _SLOT_FIN,
    # macro-valid 24 码
    "PPI_PROD_YOY": _SLOT_PPI_DET, "PPI_LIFE_YOY": _SLOT_PPI_DET,
    "PPI_MINING_YOY": _SLOT_PPI_DET, "PPI_RAWMAT_YOY": _SLOT_PPI_DET,
    "PPI_PROC_YOY": _SLOT_PPI_DET,
    "IND_PROFIT_YOY": _SLOT_PROFIT, "IND_PROFIT_STOCK": _SLOT_PROFIT,
    "IND_PROFIT_MARGIN": _SLOT_PROFIT, "IND_PROFIT_MFG_YOY": _SLOT_PROFIT,
    "FAI_YOY": _SLOT_ECO, "FAI_MFG_YOY": _SLOT_ECO,
    "FAI_REALTY_YOY": _SLOT_ECO, "FAI_INFRA_YOY": _SLOT_ECO,
    "RETAIL_YOY": _SLOT_ECO, "RETAIL_GOODS_YOY": _SLOT_ECO,
    "RETAIL_CATER_YOY": _SLOT_ECO, "RETAIL_CAR_YOY": _SLOT_ECO,
    "RETAIL_APPL_YOY": _SLOT_ECO,
    "IND_VA_YOY": _SLOT_ECO, "IND_VA_MINING_YOY": _SLOT_ECO,
    "IND_VA_MFG_YOY": _SLOT_ECO, "IND_VA_UTIL_YOY": _SLOT_ECO,
    "TRADE_EXP_YOY": _SLOT_TRADE, "TRADE_IMP_YOY": _SLOT_TRADE,
}

FREQ_DB_TO_ITEM = {"M": "monthly", "Q": "quarterly", "D": "daily"}


# ---- gap 计算（预期最新期 vs 实库最新期）----

def _prev_month(y: int, m: int) -> tuple[int, int]:
    return (y - 1, 12) if m == 1 else (y, m - 1)


def _next_month(y: int, m: int) -> tuple[int, int]:
    return (y + 1, 1) if m == 12 else (y, m + 1)


def expected_latest(freq: str, publish_day: int, today: dt.date) -> str:
    """按发布时点推算的「确定已发布」最新数据期（区间尾日口径，保守）。

    M：数据期 m 的发布日 = m 次月 publish_day；返回最近一个发布日 <= today 的数据期。
    Q：数据季 q 的发布日 = q 后第一季首月 publish_day（如 Q3 → 10 月 17 日）。
    """
    if freq == "Q":
        # 当前所处季与上一完整季（0-based：Q1=1）
        cur_q = (today.month - 1) // 3 + 1
        y, q = (today.year - 1, 4) if cur_q == 1 else (today.year, cur_q - 1)
        if q == 4:
            pub = dt.date(y + 1, 1, publish_day)
        else:
            pub = dt.date(y, q * 3 + 1, publish_day)
        if pub > today:  # 上一完整季尚未发布 → 再前推一季
            y, q = (y - 1, 4) if q == 1 else (y, q - 1)
        return f"{y}-Q{q}"
    y, m = today.year, today.month
    y, m = _prev_month(y, m)  # 候选 = 上月（数据期）
    if today.day < publish_day:  # 上月数据发布日未到 → 再前推一月
        y, m = _prev_month(y, m)
    return f"{y}-{m:02d}"


def _parse_period(period: str) -> tuple[int, int]:
    """'YYYY-MM' → (year, month)；'YYYY-Qn' → 季索引（年内 1–4）。"""
    if "Q" in period:
        y, q = period.split("-Q")
        return int(y), int(q)
    y, m = period.split("-")
    return int(y), int(m)


def gap_periods(freq: str, db_latest: str | None, today: dt.date, publish_day: int) -> int | None:
    """实库最新期与预期最新期的缺口期数（M 按月差 / Q 按季差；库领先预期 → 0）。"""
    if not db_latest:
        return None  # 无行：缺口无法从数据起点定义，不造数
    exp = expected_latest(freq, publish_day, today)
    y1, m1 = _parse_period(db_latest)
    y2, m2 = _parse_period(exp)
    if freq == "Q":
        return max(0, (y2 - y1) * 4 + (m2 - m1))
    return max(0, (y2 - y1) * 12 + (m2 - m1))


# ---- 聚合 + upsert ----

AGG_SQL = """
SELECT indicator_code,
       max(freq)                                                          AS freq,
       count(*)                                                           AS rows,
       max(period)                                                        AS latest_period,
       (array_agg(indicator_name ORDER BY period DESC, updated_at DESC))[1] AS name,
       (array_agg(source          ORDER BY period DESC, updated_at DESC))[1] AS api,
       max(updated_at)                                                    AS last_fetch_at
  FROM market.macro_indicator
 GROUP BY indicator_code
"""

UPSERT_SQL = """
INSERT INTO task.data_item
    (id, name, freq, factor_layer, api, publish_slot, job_code,
     rows, latest_period, gap_periods, last_fetch_at, status)
VALUES (%s, %s, %s, 'macro', %s, %s, %s, %s, %s, %s, %s, %s)
ON CONFLICT (id) DO UPDATE SET
    freq = EXCLUDED.freq,
    factor_layer = EXCLUDED.factor_layer,
    api = EXCLUDED.api,
    publish_slot = EXCLUDED.publish_slot,
    job_code = EXCLUDED.job_code,
    rows = EXCLUDED.rows,
    latest_period = EXCLUDED.latest_period,
    gap_periods = EXCLUDED.gap_periods,
    last_fetch_at = EXCLUDED.last_fetch_at,
    status = EXCLUDED.status,
    updated_at = now()
-- name 故意不在 UPDATE 列表（§4.5 ⑥：已有行不改名称，名称可改是用户权利）
"""


def sync_data_items(conn, today: dt.date | None = None) -> dict:
    """聚合 market.macro_indicator → 幂等 upsert task.data_item。返回摘要。"""
    today = today or dt.date.today()
    cur = conn.cursor()
    cur.execute(AGG_SQL)
    agg = cur.fetchall()

    inserted = updated = 0
    codes: list[str] = []
    for code, freq_db, rows, latest, name, api, last_fetch in agg:
        slot = PUBLISH_META.get(code)
        gap = gap_periods(freq_db, latest, today, slot[1]) if slot else None
        status = "active" if latest else "gap"
        cur.execute("SELECT 1 FROM task.data_item WHERE id = %s", (code,))
        existed = cur.fetchone() is not None
        cur.execute(UPSERT_SQL, (
            code, name, FREQ_DB_TO_ITEM.get(freq_db, freq_db), api,
            slot[0] if slot else None, JOB_OF.get(code),
            rows, latest, gap, last_fetch, status,
        ))
        inserted += 0 if existed else 1
        updated += 1 if existed else 0
        codes.append(code)
    conn.commit()
    return {"codes": len(codes), "inserted": inserted, "updated": updated, "list": codes}
