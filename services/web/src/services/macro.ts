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
  /** 细项序列：真实落库近 6 期升序；空数组 = 无真实数据源（前端待采数空态，不造数）。 */
  subs: { name: string; values: number[]; unit: string; dec: number }[];
}

/** ① 验证层关键数据（6 项，PRD §5.9.3 P10 表）：缺数 → 空数组（前端「待发布」空态）。
 *  mainValues 主走势最长近 10 年（120 期）；subs 细项数值表保留近 6 期。 */
export interface ValidItem {
  key: string;
  name: string;
  main: string;
  mainValues: { p: string; v: number }[];
  subs: { name: string; values: number[]; unit: string; dec: number }[];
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

/** 核心维度卡主/辅指标码（全部已接入采集，缺期即断开）。 */
const CORE_CODES =
  "('PMI','PMI_NM','PMI_ORDER','PMI_PROD','PMI_EXP','CPI','CPI_CORE','CPI_FOOD','PPI','M1','M2','TSF_STOCK','CRED_HH_YOY','CRED_ENT_YOY','CRED_GOV_YOY')";

/** 验证层关键数据码（G4 前置缺口：PPI 细项 / 工业利润 / 固投 / 社零 / 工增 / 进出口
 *  采集与落库未接入 → 查询为空集，前端「待发布」空态，不造数）。 */
const VALID_CODES =
  "('PPI_PROD_YOY','PPI_LIFE_YOY','PPI_MINING_YOY','PPI_RAWMAT_YOY','PPI_PROC_YOY'," +
  "'IND_PROFIT_YOY','IND_PROFIT_MARGIN'," +
  "'FAI_YOY','FAI_MFG_YOY','FAI_INFRA_YOY','FAI_REALTY_YOY'," +
  "'RETAIL_YOY','RETAIL_GOODS_YOY','RETAIL_CATER_YOY'," +
  "'IND_VA_YOY','TRADE_EXP_YOY','TRADE_IMP_YOY')";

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
/** 验证层卡走势窗口（月频近 10 年，120 期；真实可得多少期展示多少期）。 */
const VALID_N = 120;

const f6 = (map: Map<string, number>): number[] => lastN(map, CORE_N).map((x) => x.v);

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

  const series: DimSeries[] = [
    {
      key: "growth", values: lastN(seq.get("PMI") ?? new Map(), CORE_N),
      subs: [
        { name: "新订单", values: f6(seq.get("PMI_ORDER") ?? new Map()), unit: "", dec: 1 },
        { name: "生产", values: f6(seq.get("PMI_PROD") ?? new Map()), unit: "", dec: 1 },
        { name: "新出口订单", values: f6(seq.get("PMI_EXP") ?? new Map()), unit: "", dec: 1 },
        { name: "非制造业 PMI", values: f6(seq.get("PMI_NM") ?? new Map()), unit: "", dec: 1 },
      ],
    },
    {
      key: "inflation", values: lastN(seq.get("CPI") ?? new Map(), CORE_N),
      subs: [
        { name: "核心 CPI", values: f6(seq.get("CPI_CORE") ?? new Map()), unit: "%", dec: 1 },
        { name: "食品烟酒", values: f6(seq.get("CPI_FOOD") ?? new Map()), unit: "%", dec: 1 },
        { name: "PPI 同比", values: f6(seq.get("PPI") ?? new Map()), unit: "%", dec: 1 },
      ],
    },
    {
      key: "money", values: lastN(seq.get("M2") ?? new Map(), CORE_N),
      subs: [
        { name: "M1 同比", values: f6(seq.get("M1") ?? new Map()), unit: "%", dec: 1 },
        { name: "M1−M2", values: gapVals, unit: "pct", dec: 1 },
      ],
    },
    {
      key: "credit", values: lastN(seq.get("TSF_STOCK") ?? new Map(), CORE_N),
      subs: [
        { name: "居民同比", values: f6(seq.get("CRED_HH_YOY") ?? new Map()), unit: "%", dec: 1 },
        { name: "企业同比", values: f6(seq.get("CRED_ENT_YOY") ?? new Map()), unit: "%", dec: 1 },
        { name: "政府同比", values: f6(seq.get("CRED_GOV_YOY") ?? new Map()), unit: "%", dec: 1 },
      ],
    },
  ];

  // ---- ① 验证层关键数据（6 项；主走势最长近 10 年（120 期），细项数值表保留近 6 期；
  //      缺口期查询为空集 → 前端「待发布」，不造数）----
  const v = (code: string) => lastN(seq.get(code) ?? new Map(), VALID_N);
  const s6 = (code: string) => f6(seq.get(code) ?? new Map());
  const valid: ValidItem[] = [
    {
      key: "ppi", name: "PPI 同比及细项", main: "PPI 同比", mainValues: v("PPI"),
      subs: [
        { name: "生产资料", values: s6("PPI_PROD_YOY"), unit: "%", dec: 1 },
        { name: "生活资料", values: s6("PPI_LIFE_YOY"), unit: "%", dec: 1 },
        { name: "采掘", values: s6("PPI_MINING_YOY"), unit: "%", dec: 1 },
        { name: "原材料", values: s6("PPI_RAWMAT_YOY"), unit: "%", dec: 1 },
        { name: "加工工业", values: s6("PPI_PROC_YOY"), unit: "%", dec: 1 },
      ],
      source: "macro_china_ppi / NBS 分类指数", lag: "次月 9–10 日", unit: "%", dec: 1,
    },
    {
      key: "profit", name: "工业企业利润", main: "利润同比", mainValues: v("IND_PROFIT_YOY"),
      subs: [{ name: "营业收入利润率", values: s6("IND_PROFIT_MARGIN"), unit: "%", dec: 1 }],
      source: "macro_china_industrial_profit", lag: "次月 27 日", unit: "%", dec: 1,
    },
    {
      key: "fai", name: "固定资产投资", main: "累计同比", mainValues: v("FAI_YOY"),
      subs: [
        { name: "制造业", values: s6("FAI_MFG_YOY"), unit: "%", dec: 1 },
        { name: "基建", values: s6("FAI_INFRA_YOY"), unit: "%", dec: 1 },
        { name: "房地产开发", values: s6("FAI_REALTY_YOY"), unit: "%", dec: 1 },
      ],
      source: "macro_china_fixed_asset_investment", lag: "次月 15–19 日", unit: "%", dec: 1,
    },
    {
      key: "retail", name: "社会消费品零售", main: "社零同比", mainValues: v("RETAIL_YOY"),
      subs: [
        { name: "商品零售", values: s6("RETAIL_GOODS_YOY"), unit: "%", dec: 1 },
        { name: "餐饮收入", values: s6("RETAIL_CATER_YOY"), unit: "%", dec: 1 },
      ],
      source: "macro_china_consumer_goods_retail", lag: "次月 15–19 日", unit: "%", dec: 1,
    },
    {
      key: "indva", name: "工业增加值", main: "同比", mainValues: v("IND_VA_YOY"),
      subs: [],
      source: "macro_china_industrial_production", lag: "次月 15–19 日", unit: "%", dec: 1,
    },
    {
      key: "trade", name: "进出口（美元）", main: "出口同比", mainValues: v("TRADE_EXP_YOY"),
      subs: [{ name: "进口同比", values: s6("TRADE_IMP_YOY"), unit: "%", dec: 1 }],
      source: "macro_china_trade_*", lag: "次月 7 日", unit: "%", dec: 1,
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
