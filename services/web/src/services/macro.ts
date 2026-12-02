import { getPool, probe } from "./db";

/** P10 宏观数据观察页（AD-10 两区稿）：只读展示层。
 *  字段白名单契约（Spec §3 页面只读）：本服务返回结构不出现
 *  regime / asset_alloc / equity_weight 任何字段，页面不消费结论与配置。
 *  data_as_of 与批次均取自已落库数据（signal.macro_signal.as_of /
 *  market.macro_indicator 最新期），禁止 now() 冒充实时。
 *  预警命中零写回（D-25）：本服务对 signal.macro_signal 仅 SELECT。 */

export interface DimSeries {
  key: string;
  values: { p: string; v: number }[];
  /** 本序列最新真实落库期（YYYY-MM）；null = 无数据。页面据此标注数据时点，禁止 now() 冒充。 */
  asOf: string | null;
  /** 细项序列：真实落库近 6 期升序；空数组 = 库内 0 行（前端空态 + 数据时点，保留细项行，不造数）。 */
  subs: { name: string; values: number[]; unit: string; dec: number }[];
}

/** ① 验证层关键数据（6 项，PRD §5.9.3 P10 表）：缺数 → 空数组（前端空态 + 数据时点，保留细项行）。
 *  页面展示近 6 期；数据库保留 120 期（近 10 年）供后续回测。 */
export interface ValidItem {
  key: string;
  name: string;
  main: string;
  mainValues: { p: string; v: number }[];
  /** 主指标最新真实落库期（YYYY-MM）；null = 无数据。用于页面数据时点标注（如进出口仅到 2025-07）。 */
  asOf: string | null;
  subs: { name: string; values: number[]; unit: string; dec: number }[];
  /** 采集侧口径说明（nbs_esdata / pbc_afre_stock / customs，2026-11-30 校正）；仅在服务层留痕，页面不展示。 */
  source: string;
  lag: string;
  unit: string;
  dec: number;
}

/** ② 命中日志（只读；AD-14）：来自 signal.macro_warn_hit，仅 SELECT，
 *  零写回 macro_signal（D-25）。表未建 / 无记录 → 空数组（缺数空态，不兜底）。 */
export interface HitLogRow {
  time: string;
  ruleCode: string;
  indicator: string;
  detail: string;
  level: string; // warn 预警 / info 提示 / ref 参考
}

export interface MacroData {
  available: boolean;
  reason?: string;
  /** 页头数据截至：最新已落库批次 as_of；无批次时回落指标最新期；库空 → null。 */
  dataAsOf: string | null;
  /** 批次：signal.macro_signal.as_of（已落库批次）；无批次 → null。 */
  batch: string | null;
  series: DimSeries[];
  valid: ValidItem[];
  hitLog: HitLogRow[];
}

/** 核心维度卡主/辅指标码（全部已接入采集，缺期即断开）。
 *  居民/企业/政府同比口径为 pbc_afre_stock 央行信贷收支表三部门映射（采集侧维护，页面不展示）。 */
const CORE_CODES =
  "('PMI','PMI_NM','PMI_ORDER','PMI_PROD','PMI_EXP','CPI','CPI_CORE','CPI_FOOD','PPI','M1','M2','TSF_STOCK','CRED_HH_YOY','CRED_ENT_YOY','CRED_GOV_YOY')";

/** 验证层关键数据码（R-AD-18 细项清单：PPI 5 / 利润 3 / 固投 3 / 社零 4 / 工增 3 门类 / 进出口 2）。
 *  全部码已按需求 §5.9.3（2026-11-30 校正）换源落库：统计局新平台 esData（PPI/利润/固投/社零/工增/进出口）
 *  + NBS 月度新闻稿口径（基建投资 FAI_INFRA_YOY）+ 海关总署兜底（进出口分国别/分商品，页面不展示）。
 *  原金十接口已移除；缺期即断开，返回空数组 → 前端「缺口 + 数据时点」空态并保留细项行。 */
const VALID_CODES =
  "('PPI_PROD_YOY','PPI_LIFE_YOY','PPI_MINING_YOY','PPI_RAWMAT_YOY','PPI_PROC_YOY'," +
  "'IND_PROFIT_YOY','IND_PROFIT_MARGIN','IND_PROFIT_STOCK','IND_PROFIT_MFG_YOY'," +
  "'FAI_YOY','FAI_MFG_YOY','FAI_INFRA_YOY','FAI_REALTY_YOY'," +
  "'RETAIL_YOY','RETAIL_GOODS_YOY','RETAIL_CATER_YOY','RETAIL_CAR_YOY','RETAIL_APPL_YOY'," +
  "'IND_VA_YOY','IND_VA_MINING_YOY','IND_VA_MFG_YOY','IND_VA_UTIL_YOY'," +
  "'TRADE_EXP_YOY','TRADE_IMP_YOY')";

/** DATE（pg → 本地时区午夜 Date）→ YYYY-MM-DD，避免 toISOString 的 UTC 偏移掉一天。 */
function fmtDate(d: Date): string {
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${m}-${day}`;
}

/** 取某指标码最后 n 期序列（升序，真实落库值，缺期即断开）。 */
function lastN(map: Map<string, number>, n: number): { p: string; v: number }[] {
  return [...map.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).slice(-n)
    .map(([p, v]) => ({ p, v }));
}

/** 核心维度卡走势窗口（月频近 6 期）。 */
const CORE_N = 6;
/** 页面展示统一近 6 期；数据库验证层保留 120 期（近 10 年）供后续回测，展示层不拉全量。 */

const f6 = (map: Map<string, number>): number[] => lastN(map, CORE_N).map((x) => x.v);

/** 序列最新真实期（数据时点）：无落库行 → null，页面标「数据时点 —」，不用 now()。 */
const asOfOf = (arr: { p: string }[]): string | null => (arr.length ? arr[arr.length - 1].p : null);

export async function getMacro(): Promise<MacroData> {
  const p = await probe();
  if (!p.available) {
    return { available: false, reason: p.reason, dataAsOf: null, batch: null, series: [], valid: [], hitLog: [] };
  }
  const db = getPool()!;
  const [bq, mq] = await Promise.all([
    // A-AD10-06 批次来自已落库批次：signal.macro_signal.as_of
    db.query(`SELECT as_of FROM signal.macro_signal ORDER BY as_of DESC LIMIT 1`),
    db.query(
      `SELECT indicator_code, period, val, yoy FROM market.macro_indicator
         WHERE freq = 'M' AND (indicator_code IN ${CORE_CODES} OR indicator_code IN ${VALID_CODES})
         ORDER BY indicator_code, period`,
    ),
  ]);

  // ---- ② 命中日志：只读 signal.macro_warn_hit；表未建 / 无记录 → 空数组（不兜底） ----
  const b0 = bq.rows[0];
  const hitLog: HitLogRow[] = await (async () => {
    if (b0?.as_of == null) return [];
    try {
      const hq = await db.query(
        `SELECT to_char(hit_time, 'YYYY-MM-DD HH24:MI') AS hit_time,
                rule_code, indicator, detail, level
           FROM signal.macro_warn_hit
          WHERE as_of = $1 ORDER BY hit_time DESC, rule_code`,
        [b0.as_of instanceof Date ? fmtDate(b0.as_of) : String(b0.as_of)],
      );
      return hq.rows.map((x) => ({
        time: String(x.hit_time),
        ruleCode: String(x.rule_code),
        indicator: String(x.indicator),
        detail: String(x.detail),
        level: String(x.level),
      }));
    } catch {
      return []; // 表未迁移/库异常 → 缺数空态，不造数
    }
  })();

  // ---- 指标序列：全部来自真实落库值（同比优先，无同比取原值），缺期即断开 ----
  const seq = new Map<string, Map<string, number>>();
  for (const row of mq.rows) {
    const code: string = row.indicator_code;
    const period: string = row.period;
    const v = row.yoy != null ? Number(row.yoy) : row.val != null ? Number(row.val) : null;
    if (v == null || Number.isNaN(v)) continue;
    if (!seq.has(code)) seq.set(code, new Map());
    seq.get(code)!.set(period, v);
  }

  // ---- ① 核心维度卡（4 张，PRD P10 主/辅指标表）----
  const gapVals = (() => {
    const m1 = lastN(seq.get("M1") ?? new Map(), CORE_N);
    const m2m = new Map(lastN(seq.get("M2") ?? new Map(), CORE_N).map((x) => [x.p, x.v]));
    // M1−M2：同月对齐逐期真实相减（期数不齐取交集，不补算）
    return m1.filter((x) => m2m.has(x.p)).map((x) => +(x.v - m2m.get(x.p)!).toFixed(1));
  })();

  const pmi = lastN(seq.get("PMI") ?? new Map(), CORE_N);
  const cpi = lastN(seq.get("CPI") ?? new Map(), CORE_N);
  const m2 = lastN(seq.get("M2") ?? new Map(), CORE_N);
  const tsf = lastN(seq.get("TSF_STOCK") ?? new Map(), CORE_N);

  const series: DimSeries[] = [
    {
      key: "growth", values: pmi, asOf: asOfOf(pmi),
      subs: [
        { name: "新订单", values: f6(seq.get("PMI_ORDER") ?? new Map()), unit: "", dec: 1 },
        { name: "生产", values: f6(seq.get("PMI_PROD") ?? new Map()), unit: "", dec: 1 },
        { name: "新出口订单", values: f6(seq.get("PMI_EXP") ?? new Map()), unit: "", dec: 1 },
        { name: "非制造业 PMI", values: f6(seq.get("PMI_NM") ?? new Map()), unit: "", dec: 1 },
      ],
    },
    {
      key: "inflation", values: cpi, asOf: asOfOf(cpi),
      subs: [
        { name: "核心 CPI", values: f6(seq.get("CPI_CORE") ?? new Map()), unit: "%", dec: 1 },
        { name: "食品烟酒", values: f6(seq.get("CPI_FOOD") ?? new Map()), unit: "%", dec: 1 },
        { name: "PPI 同比", values: f6(seq.get("PPI") ?? new Map()), unit: "%", dec: 1 },
      ],
    },
    {
      key: "money", values: m2, asOf: asOfOf(m2),
      subs: [
        { name: "M1 同比", values: f6(seq.get("M1") ?? new Map()), unit: "%", dec: 1 },
        { name: "M1−M2", values: gapVals, unit: "pct", dec: 1 },
      ],
    },
    {
      key: "credit", values: tsf, asOf: asOfOf(tsf),
      subs: [
        { name: "居民同比", values: f6(seq.get("CRED_HH_YOY") ?? new Map()), unit: "%", dec: 1 },
        { name: "企业同比", values: f6(seq.get("CRED_ENT_YOY") ?? new Map()), unit: "%", dec: 1 },
        { name: "政府同比", values: f6(seq.get("CRED_GOV_YOY") ?? new Map()), unit: "%", dec: 1 },
      ],
    },
  ];

  // ---- ① 验证层关键数据（6 项；页面展示近 6 期，与核心卡一致；
  //      数据库保留 120 期供回测；缺口期查询为空集 → 前端「待发布」，不造数）----
  const v = (code: string) => lastN(seq.get(code) ?? new Map(), CORE_N);
  const s6 = (code: string) => f6(seq.get(code) ?? new Map());
  const valid: ValidItem[] = [
    {
      key: "ppi", name: "PPI 同比及细项", main: "PPI 同比", mainValues: v("PPI"), asOf: asOfOf(v("PPI")),
      subs: [
        { name: "生产资料", values: s6("PPI_PROD_YOY"), unit: "%", dec: 1 },
        { name: "生活资料", values: s6("PPI_LIFE_YOY"), unit: "%", dec: 1 },
        { name: "采掘", values: s6("PPI_MINING_YOY"), unit: "%", dec: 1 },
        { name: "原材料", values: s6("PPI_RAWMAT_YOY"), unit: "%", dec: 1 },
        { name: "加工工业", values: s6("PPI_PROC_YOY"), unit: "%", dec: 1 },
      ],
      source: "nbs_esdata「工业生产者出厂价格指数」（2026-11-30 校正，原 macro_china_ppi）",
      lag: "次月 9–10 日", unit: "%", dec: 1,
    },
    {
      key: "profit", name: "工业企业利润", main: "利润同比", mainValues: v("IND_PROFIT_YOY"), asOf: asOfOf(v("IND_PROFIT_YOY")),
      subs: [
        { name: "营业收入利润率", values: s6("IND_PROFIT_MARGIN"), unit: "%", dec: 1 },
        // 产成品存货同比 = 存量同比（esData「增减(%)」，累计口径）；制造业利润取新闻稿正文累计口径
        { name: "产成品存货同比", values: s6("IND_PROFIT_STOCK"), unit: "%", dec: 1 },
        { name: "制造业利润同比", values: s6("IND_PROFIT_MFG_YOY"), unit: "%", dec: 1 },
      ],
      source: "nbs_esdata「工业企业主要经济指标」（2026-11-30 校正，原 macro_china_industrial_profit）",
      lag: "次月 27 日", unit: "%", dec: 1,
    },
    {
      key: "fai", name: "固定资产投资", main: "累计同比", mainValues: v("FAI_YOY"), asOf: asOfOf(v("FAI_YOY")),
      subs: [
        { name: "制造业", values: s6("FAI_MFG_YOY"), unit: "%", dec: 1 },
        { name: "基建", values: s6("FAI_INFRA_YOY"), unit: "%", dec: 1 },
        { name: "房地产开发", values: s6("FAI_REALTY_YOY"), unit: "%", dec: 1 },
      ],
      source: "nbs_esdata「按行业分固定资产投资增速」（2026-11-30 校正，原 macro_china_fixed_asset_investment）",
      lag: "次月 15–19 日", unit: "%", dec: 1,
    },
    {
      key: "retail", name: "社会消费品零售", main: "社零同比", mainValues: v("RETAIL_YOY"), asOf: asOfOf(v("RETAIL_YOY")),
      subs: [
        { name: "商品零售", values: s6("RETAIL_GOODS_YOY"), unit: "%", dec: 1 },
        { name: "餐饮收入", values: s6("RETAIL_CATER_YOY"), unit: "%", dec: 1 },
        // 分品类：RETAIL_CAR_YOY 等库内 0 行，保留行 + 空态 + 数据时点
        { name: "汽车类", values: s6("RETAIL_CAR_YOY"), unit: "%", dec: 1 },
        { name: "家电类", values: s6("RETAIL_APPL_YOY"), unit: "%", dec: 1 },
      ],
      source: "nbs_esdata「社会消费品零售总额 / 按消费类型分」（2026-11-30 校正，原 macro_china_consumer_goods_retail）",
      lag: "次月 15–19 日", unit: "%", dec: 1,
    },
    {
      key: "indva", name: "工业增加值", main: "同比", mainValues: v("IND_VA_YOY"), asOf: asOfOf(v("IND_VA_YOY")),
      subs: [
        // 三大门类取表内「_同比增长(%)」行（当月同比，与「累计增长」行分列；2026-12-02 逐期校验）
        { name: "采矿业", values: s6("IND_VA_MINING_YOY"), unit: "%", dec: 1 },
        { name: "制造业", values: s6("IND_VA_MFG_YOY"), unit: "%", dec: 1 },
        { name: "电力热力燃气及水", values: s6("IND_VA_UTIL_YOY"), unit: "%", dec: 1 },
      ],
      source: "nbs_esdata「按三大门类分工业增加值增长速度」（2026-11-30 校正，原 macro_china_industrial_production）",
      lag: "次月 15–19 日", unit: "%", dec: 1,
    },
    {
      key: "trade", name: "进出口（美元）", main: "出口同比", mainValues: v("TRADE_EXP_YOY"), asOf: asOfOf(v("TRADE_EXP_YOY")),
      subs: [
        // 主指标=出口同比（走势本身），细项区不再重复列出（R-AD-18 主指标不重复）；仅列进口同比
        { name: "进口同比", values: s6("TRADE_IMP_YOY"), unit: "%", dec: 1 },
      ],
      source: "nbs_esdata「货物进出口总额」；分国别/分商品 customs 兜底（2026-11-30 校正，原 macro_china_trade_*）",
      lag: "次月 7 日", unit: "%", dec: 1,
    },
  ];

  // ---- 页头 data_as_of / 批次：来自已落库数据，禁止 now() ----
  const b = bq.rows[0];
  let dataAsOf: string | null = null;
  let batch: string | null = null;
  if (b?.as_of != null) {
    batch = b.as_of instanceof Date ? fmtDate(b.as_of) : String(b.as_of);
    dataAsOf = batch;
  } else {
    const periods = [...seq.values()].flatMap((m) => [...m.keys()]).sort();
    dataAsOf = periods.length ? periods[periods.length - 1] : null;
  }

  return { available: true, dataAsOf, batch, series, valid, hitLog };
}
