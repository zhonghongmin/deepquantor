import { getPool, probe } from "./db";

/**
 * P11 微观数据页数据供给（MI-07 · §3.2.3 唯一口径）：只读展示层。
 *
 * 契约常量单一定义处（与 Python 侧 dq/data/fetch_micro_real.py MICRO_CODES 对齐，
 * 变更须两侧同步）：五类观测 key = buffett / fin_lev / deal_lev / erp / crowd_conc，
 * 每类主值 + 分量的 indicator_code 白名单集中于此，避免双写漂移。
 *
 * 只读纪律（D-25 / 只读铁律）：本服务对 market.macro_indicator 仅 SELECT，
 * 零写表 / 零写缓存触发采数；SQL 显式 ORDER BY（确定性铁律）。
 * data_as_of 一律取自已落库数据最新期，禁止 now() 冒充实时（A-MI07-03）。
 * 缺数日期数值位 null 不补零、不外推（A-MI07-04 / N-MI07-01）。
 */

/** 五类观测定义：key → (名称, 单位, 主值码, 分量码)。与 Python MICRO_CODES 白名单一致。 */
export const MICRO_SERIES_DEF = [
  {
    key: "buffett",
    name: "巴菲特指标（TTM）",
    unit: "%",
    mainCode: "BUFFETT_RATIO",
    componentCodes: ["ALL_A_MKTCAP", "GDP_TTM"],
  },
  {
    key: "fin_lev",
    name: "融资杠杆率",
    unit: "%",
    mainCode: "FIN_LEV_RATIO",
    componentCodes: ["FIN_BALANCE", "FLOAT_MKTCAP"],
  },
  {
    key: "deal_lev",
    name: "成交杠杆率",
    unit: "%",
    mainCode: "DEAL_LEV_RATIO",
    componentCodes: ["FIN_BUY", "TRADE_AMOUNT"],
  },
  {
    key: "erp",
    name: "股债性价比",
    unit: "pct",
    mainCode: "ERP_SPREAD",
    componentCodes: ["EARN_YIELD", "BOND10Y_YIELD"],
  },
  {
    key: "crowd_conc",
    name: "全市场拥挤度（成交集中度）",
    unit: "%",
    mainCode: "CROWD_CONC",
    componentCodes: ["TOPN_AMOUNT", "ALL_AMOUNT"],
  },
] as const;

/** 全部涉及的 indicator_code 白名单（SQL IN 列表，集中定义；含第五类拥挤度主值/分量）。 */
export const MICRO_CODES_ALL: string[] = MICRO_SERIES_DEF.flatMap((s) => [
  s.mainCode,
  ...s.componentCodes,
]);

/** Top-N 行业成交额默认 N（A-AD12-14：默认 5 可配；申万一级行业数上限 31）。 */
export const MICRO_TOP_N_DEFAULT = 5;

/** 入参归一化：非法值一律回退默认 5，不进入 SQL（纯展示参数）。 */
export function normalizeTopN(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isInteger(n) && n >= 1 && n <= 31 ? n : MICRO_TOP_N_DEFAULT;
}

/** 近 1 年窗口的观测点（缺数日期数值位 null，不补零）。 */
export interface MicroPoint {
  date: string; // YYYY-MM-DD
  main: number | null;
  components: Record<string, number | null>;
}

/** 单类观测序列。data_as_of = 主值序列最新落库期（主值全缺才回退分量最新期；非 now）；无数据 → null（前端空态 + 数据时点）。 */
export interface MicroSeries {
  key: string;
  name: string;
  unit: string;
  /** 是否有真实数据（缺序列 → false，前端空态，保留卡片位）。 */
  available: boolean;
  data_as_of: string | null;
  /** 缺数/降级维度说明数组（如 "GDP_TTM 缺数 12/243 日"），无降级 → 空数组。 */
  degraded_dims: string[];
  points: MicroPoint[];
}

/** /api/micro/observations 响应 data 结构（根字段白名单固定，新增 top_n 不改 series/point 字段）。 */
export interface MicroObservations {
  available: boolean;
  reason: string | null;
  /** 近 1 年窗口起点（YYYY-MM-DD，请求日往前 1 个自然年，数据驱动不硬编码点数）。 */
  window_start: string;
  /** Top-N 行业数（可配，默认 5；A-AD12-14）。 */
  top_n: number;
  series: MicroSeries[];
}

/** 查询窗口参数：缺省 = 今天往前 1 个自然年（自然年，由数据驱动）。 */
function defaultWindowStart(today: Date): string {
  const s = new Date(today);
  s.setFullYear(s.getFullYear() - 1);
  const m = String(s.getMonth() + 1).padStart(2, "0");
  const d = String(s.getDate()).padStart(2, "0");
  return `${s.getFullYear()}-${m}-${d}`;
}

export async function getMicroObservations(
  windowStart?: string,
  today: Date = new Date(),
  topN: unknown = MICRO_TOP_N_DEFAULT,
): Promise<MicroObservations> {
  const win = windowStart ?? defaultWindowStart(today);
  const n = normalizeTopN(topN);
  const p = await probe();
  if (!p.available) {
    return { available: false, reason: p.reason ?? "数据源不可用", window_start: win, top_n: n, series: [] };
  }
  const db = getPool()!;
  const codes = MICRO_CODES_ALL.map((c) => `'${c}'`).join(",");
  const res = await db.query(
    `SELECT indicator_code, period, val FROM market.macro_indicator
      WHERE freq = 'D' AND indicator_code IN (${codes}) AND period >= $1
      ORDER BY indicator_code, period ASC`,
    [win],
  );

  // code → (period → val)；val 为 null 的行不参与（缺数）
  const seq = new Map<string, Map<string, number>>();
  for (const row of res.rows) {
    const code: string = row.indicator_code;
    const period: string = row.period;
    const v = row.val != null ? Number(row.val) : null;
    if (v == null || Number.isNaN(v)) continue;
    if (!seq.has(code)) seq.set(code, new Map());
    seq.get(code)!.set(period, v);
  }

  const series: MicroSeries[] = MICRO_SERIES_DEF.map((def) => {
    const involved = [def.mainCode, ...def.componentCodes];
    const maps = involved.map((c) => seq.get(c) ?? new Map<string, number>());
    // 日期轴 = 该类全部码的日期并集（真实数据驱动，升序；SQL 已 ORDER BY，此处再排序保证确定性）
    const dates = [...new Set(maps.flatMap((m) => [...m.keys()]))].sort();

    // data_as_of = 主值序列最新期（Orchestrator 决议 2026-12-03）；仅当主值完全缺失时
    // 才回退分量的最新期，且此时 degraded_dims 必带主值缺数标注（见下方 degradedDims）。
    // 全无 → null（禁止 now()）
    let dataAsOf: string | null = null;
    const mainMap = maps[0];
    if (mainMap.size > 0) {
      const ks = [...mainMap.keys()].sort();
      dataAsOf = ks[ks.length - 1];
    } else {
      for (const m of maps.slice(1)) {
        const ks = [...m.keys()].sort();
        if (ks.length) {
          const latest = ks[ks.length - 1];
          if (dataAsOf == null || latest > dataAsOf) dataAsOf = latest;
        }
      }
    }

    // degraded_dims：主值或任一分量在轴上缺数 → 如实说明（不补零）
    const degradedDims: string[] = [];
    if (dates.length === 0) {
      degradedDims.push("全程缺数（库内无该类观测）");
    } else {
      for (const [code, m] of involved.map((c, i) => [c, maps[i]] as const)) {
        const missing = dates.length - m.size;
        if (missing > 0) {
          degradedDims.push(`${code} 缺数 ${missing}/${dates.length} 日`);
        }
      }
    }

    const points: MicroPoint[] = dates.map((date) => {
      const main = maps[0].get(date) ?? null;
      const components: Record<string, number | null> = {};
      def.componentCodes.forEach((c, i) => {
        components[c] = maps[i + 1].get(date) ?? null;
      });
      return { date, main, components };
    });

    return {
      key: def.key,
      name: def.name,
      unit: def.unit,
      available: points.length > 0,
      data_as_of: dataAsOf,
      degraded_dims: degradedDims,
      points,
    };
  });

  return { available: true, reason: null, window_start: win, top_n: n, series };
}
