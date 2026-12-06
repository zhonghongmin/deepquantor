/**
 * AD-12 双轨风险标尺纯函数模块（页首观察区五卡 · 《数据策略总文档》§3.2.3 唯一口径）。
 *
 * 定档 = 经验阈值 × 10 年分位双轨校准，两轨不一致时取更保守（风险更高）档：
 *  - 经验档：由最新主值按 §3.2.3「经验阈值（4 项）」5 档映射纯函数计算（expTierOf）；
 *    巴菲特 <50 低估 / 60–90 合理 / >110 高估；融资杠杆 <1.5 极冷 / 1.5–2.5 常态 / >4.5 过热；
 *    成交杠杆 <5 极冷 / 5–8 低 / 8–12 常态 / 12–16 偏热 / >16 过热；
 *    股债性价比 >5 极便宜 / 4–5 低 / 3–4 中 / 2–3 高 / <2 极贵（值越低风险越高，反向映射）；
 *    全市场拥挤度 近 1 年 P20/P40/P60/P80 = 50.57/52.86/56.32/60.18（值越高越拥挤）。
 *  - 分位档：本期近 10 年分位缓存未建，采用 §3.2.3 双轨表给定档位作静态默认
 *    （巴菲特 中 / 融资 极高 / 成交 极高 / 股债 低）；G5：待 AD-02⑤ 配置口交付后
 *    接入 risk_tier_config（#datamgmt「风险分档配置」Tab 维护），替换此静态默认。
 *  - 结论档 = max(经验档索引, 分位档索引)（股债性价比反向映射后同样取更保守者）。
 *
 * 只读铁律（N-RISK-01）：本模块为纯函数 + 常量，无 IO、无配置入口、无写回、无信号副作用。
 * 10 年 5 档边界仅作展示标尺（相对自身历史位置），不预测收益、不构成因子有效性证据。
 */

export const RISK_LEVELS = ["极低", "低", "中", "高", "极高"] as const;
export type RiskLevel = (typeof RISK_LEVELS)[number];

/** 5 档色（低→高，效果色 MT_RISK.colors：绿→黄→红）。 */
export const RISK_COLORS = ["#2e9b57", "#7bb661", "#e0b445", "#e8843c", "#d9483b"] as const;

export type MicroRiskKey = "buffett" | "fin_lev" | "deal_lev" | "erp" | "crowd_conc";
/** high = 值越高风险越高；low = 值越低风险越高（股债性价比，反向映射）。 */
export type RiskDir = "high" | "low";

export interface MicroRiskDef {
  key: MicroRiskKey;
  dir: RiskDir;
  /** 配置中心 5 档切点（与 microstructure 冻结契约 cuts 对齐，decadeCuts 别名）。 */
  cuts: [number, number, number, number];
  /** 经验阈值 5 档切点（4 个；high 按指标值升序、low 降序）——§3.2.3「经验阈值（4 项）」。 */
  expCuts: [number, number, number, number];
  /** 近 10 年 5 档边界切点（低→高）——§3.2.3 双轨表「10 年 5 档边界」列。 */
  decadeCuts: [number, number, number, number];
  unit: string;
  /** 经验阈值描述（标尺 title 提示用，对照效果色 MT_RISK.expDesc）。 */
  expDesc: string;
  /** 分位档静态默认（§3.2.3 双轨表「分位档」列；G5 后由 risk_tier_config 接管）。 */
  pctTier: RiskLevel;
}

export const MICRO_RISK_DEF: Record<MicroRiskKey, MicroRiskDef> = {
  buffett: {
    key: "buffett", dir: "high",
    cuts: [64.0, 66.69, 73.65, 77.88],
    expCuts: [50, 60, 90, 110],
    decadeCuts: [64.0, 66.69, 73.65, 77.88],
    unit: "%", expDesc: "<50%低估/60–90%合理/>110%高估", pctTier: "中",
  },
  fin_lev: {
    key: "fin_lev", dir: "high",
    cuts: [1.96, 2.16, 2.25, 2.37],
    expCuts: [1.5, 2.5, 3.5, 4.5],
    decadeCuts: [1.96, 2.16, 2.25, 2.37],
    unit: "%", expDesc: "<1.5%极冷/1.5–2.5%常态/>4.5%过热", pctTier: "极高",
  },
  deal_lev: {
    key: "deal_lev", dir: "high",
    cuts: [4.38, 4.84, 5.56, 6.91],
    expCuts: [5, 8, 12, 16],
    decadeCuts: [4.38, 4.84, 5.56, 6.91],
    unit: "%", expDesc: "<5%极冷/8–12%常态/>16%过热", pctTier: "极高",
  },
  erp: {
    key: "erp", dir: "low",
    cuts: [5.05, 4.4, 3.9, 2.9],
    expCuts: [5, 4, 3, 2],
    decadeCuts: [5.05, 4.4, 3.9, 2.9],
    unit: "pct", expDesc: ">5pct极便宜/4–5低/<2pct极贵", pctTier: "低",
  },
  crowd_conc: {
    key: "crowd_conc", dir: "high",
    cuts: [50.57, 52.86, 56.32, 60.18],
    expCuts: [50.57, 52.86, 56.32, 60.18],
    decadeCuts: [50.57, 52.86, 56.32, 60.18],
    unit: "%", expDesc: "近1年分位(值越高越拥挤)", pctTier: "高",
  },
};

export const MICRO_RISK_KEYS: MicroRiskKey[] = ["buffett", "fin_lev", "deal_lev", "erp", "crowd_conc"];

/** 经验档索引（0=极低 … 4=极高）。high：值 < 切点归低档（切点属更高档）；low：值 ≥ 切点归低档。 */
export function expTierIndex(def: MicroRiskDef, v: number): number {
  const c = def.expCuts;
  if (def.dir === "high") {
    return v < c[0] ? 0 : v < c[1] ? 1 : v < c[2] ? 2 : v < c[3] ? 3 : 4;
  }
  return v >= c[0] ? 0 : v >= c[1] ? 1 : v >= c[2] ? 2 : v >= c[3] ? 3 : 4;
}

/** 两位小数并去尾零（64.00→"64"、66.69→"66.69"、4.40→"4.4"）。 */
function fmtCut(n: number): string {
  return n.toFixed(2).replace(/\.?0+$/, "");
}

/** 近 10 年 5 档区间文案（title 提示用，对照效果色 MT_RISK.ranges 形态，两位小数）。 */
export function riskRanges(def: MicroRiskDef): string[] {
  const c = def.decadeCuts, u = def.unit, f = (n: number) => n.toFixed(2);
  if (def.dir === "high") {
    return [`< ${f(c[0])}${u}`, `${f(c[0])} ~ ${f(c[1])}${u}`, `${f(c[1])} ~ ${f(c[2])}${u}`, `${f(c[2])} ~ ${f(c[3])}${u}`, `≥ ${f(c[3])}${u}`];
  }
  return [`≥ ${f(c[0])}${u}`, `${f(c[1])} ~ ${f(c[0])}${u}`, `${f(c[2])} ~ ${f(c[1])}${u}`, `${f(c[3])} ~ ${f(c[2])}${u}`, `< ${f(c[3])}${u}`];
}

/** 双轨标尺结论（A-RISK-01：level 即 risk_tier.level，逐字相等）。 */
export interface RiskTier {
  key: MicroRiskKey;
  /** 结论档（取更保守者），与 risk_tier.level 逐字相等。 */
  level: RiskLevel;
  /** 结论档索引 + 1（1~5，标尺高亮段位）。 */
  risk: number;
  /** 结论档色。 */
  color: string;
  expTier: RiskLevel;
  pctTier: RiskLevel;
  /** 近 10 年 5 档区间（title 提示 / 脚注用）。 */
  ranges: string[];
  /** 标尺 title 文案（A-AD12-12：经验档、分位档与 5 档区间）。 */
  tip: string;
}

/** 由最新主值计算双轨结论档（纯函数；分位档取 §3.2.3 静态默认，G5 后换 risk_tier_config）。 */
export function riskTierOf(key: MicroRiskKey, latest: number): RiskTier {
  const def = MICRO_RISK_DEF[key];
  const ei = expTierIndex(def, latest);
  const pi = RISK_LEVELS.indexOf(def.pctTier);
  const fi = Math.max(ei, pi); // 两轨取更保守（风险更高）档
  const ranges = riskRanges(def);
  const tip =
    "双轨校准(经验阈值×10年分位,取更保守)：经验档=" + RISK_LEVELS[ei] +
    "[" + def.expDesc + "]；分位档=" + RISK_LEVELS[pi] +
    "；结论=" + RISK_LEVELS[fi] + "。10年5档：" + ranges.join(" | ");
  return {
    key,
    level: RISK_LEVELS[fi],
    risk: fi + 1,
    color: RISK_COLORS[fi],
    expTier: RISK_LEVELS[ei],
    pctTier: def.pctTier,
    ranges,
    tip,
  };
}

/** 5 段色条模型（恰 1 段高亮 = 结论档；A-AD12-11）。 */
export function riskSegments(tier: RiskTier): { color: string; on: boolean }[] {
  return RISK_COLORS.map((color, i) => ({ color, on: i === tier.risk - 1 }));
}

/** 脚注 note（对照效果色 mt-note 文案骨架；当前档数值由真实数据推导，不硬编码）。 */
export function riskNote(key: MicroRiskKey, latest: number, tier: RiskTier): string {
  const def = MICRO_RISK_DEF[key];
  const c = def.decadeCuts, u = def.unit, f = fmtCut;
  const body = def.dir === "high"
    ? `极低<${f(c[0])}${u}｜低${f(c[0])}–${f(c[1])}${u}｜中${f(c[1])}–${f(c[2])}${u}｜高${f(c[2])}–${f(c[3])}${u}｜极高≥${f(c[3])}${u}`
    : `极低≥${f(c[0])}${u}｜低${f(c[1])}–${f(c[0])}${u}｜中${f(c[2])}–${f(c[1])}${u}｜高${f(c[3])}–${f(c[2])}${u}｜极高<${f(c[3])}${u}`;
  const head = def.dir === "high" ? "近10年5档(低→高)：" : "近10年5档(低→高,值越低风险越高)：";
  const kouJing: Record<MicroRiskKey, string> = {
    buffett: "全A市值(沪深北)÷滚动12月GDP(TTM)",
    fin_lev: "融资余额÷流通市值",
    deal_lev: "融资买入额÷成交额",
    erp: "盈利收益率−10Y国债",
    crowd_conc: "申万一级行业成交额Top-N之和÷全市场成交额",
  };
  return `${head}${body}。当前${latest.toFixed(2)}${u}处${tier.level}档(经验${tier.expTier}/分位${tier.pctTier},双轨取保守)。口径=${kouJing[key]}`;
}

/* ── 卡片静态元数据（对照效果图 microTrend 五卡；文案/色值 1:1）── */

export interface CardSeriesMeta {
  /** 展示名（legend / hover 浮层）。 */
  name: string;
  color: string;
  dec: number;
  unit: string;
  /** 虚线（名义 GDP TTM as-of 阶梯展示约束 ③）。 */
  dash?: boolean;
  /** 分量 code（主值序列为空 = 取 point.main）。 */
  compCode?: string;
}

export interface MicroCardMeta {
  key: MicroRiskKey;
  /** 卡头 icon 字与底色。 */
  ic: string;
  icbg: string;
  title: string;
  formula: string;
  /** 三序列：[主值, 分量1, 分量2]，各自区间归一化（展示约束 ①）。 */
  series: [CardSeriesMeta, CardSeriesMeta, CardSeriesMeta];
}

export const MICRO_CARDS_META: MicroCardMeta[] = [
  {
    key: "buffett", ic: "巴", icbg: "#0a5fa8",
    title: "巴菲特指标（TTM）",
    formula: "全 A 市值（沪+深+京） ÷ 滚动 12 个月名义 GDP（TTM）",
    series: [
      { name: "巴菲特指标", color: "#0060C0", dec: 2, unit: "%" },
      { name: "全 A 市值(三所)", color: "#d98a00", dec: 0, unit: "亿元", compCode: "ALL_A_MKTCAP" },
      { name: "名义 GDP TTM", color: "#6b4bc4", dec: 0, unit: "亿元", dash: true, compCode: "GDP_TTM" },
    ],
  },
  {
    key: "fin_lev", ic: "融", icbg: "#0e7a5f",
    title: "融资杠杆率",
    formula: "沪深两市融资余额 ÷ 沪深两市流通市值",
    series: [
      { name: "融资杠杆率", color: "#0060C0", dec: 2, unit: "%" },
      { name: "融资余额", color: "#d98a00", dec: 0, unit: "亿元", compCode: "FIN_BALANCE" },
      { name: "流通市值", color: "#6b4bc4", dec: 0, unit: "亿元", compCode: "FLOAT_MKTCAP" },
    ],
  },
  {
    key: "deal_lev", ic: "成", icbg: "#b46800",
    title: "成交杠杆率",
    formula: "沪深两市融资买入额 ÷ 沪深两市成交金额",
    series: [
      { name: "成交杠杆率", color: "#0060C0", dec: 2, unit: "%" },
      { name: "融资买入额", color: "#d98a00", dec: 0, unit: "亿元", compCode: "FIN_BUY" },
      { name: "成交金额", color: "#6b4bc4", dec: 0, unit: "亿元", compCode: "TRADE_AMOUNT" },
    ],
  },
  {
    key: "erp", ic: "债", icbg: "#4c4fa8",
    title: "股债性价比",
    formula: "盈利收益率（沪市平均 PE 倒数） − 10Y 中债国债",
    series: [
      { name: "股债性价比", color: "#0060C0", dec: 2, unit: "pct" },
      { name: "盈利收益率", color: "#d98a00", dec: 2, unit: "%", compCode: "EARN_YIELD" },
      { name: "10Y 国债", color: "#6b4bc4", dec: 2, unit: "%", compCode: "BOND10Y_YIELD" },
    ],
  },
  {
    key: "crowd_conc", ic: "拥", icbg: "#8a2f6b",
    title: "全市场拥挤度（成交集中度）",
    formula: "申万一级行业成交额 Top-N（默认 5，可配）之和 ÷ 全市场成交额",
    series: [
      { name: "全市场拥挤度", color: "#0060C0", dec: 2, unit: "%" },
      { name: "Top-N 行业成交额", color: "#d98a00", dec: 0, unit: "亿元", compCode: "TOPN_AMOUNT" },
      { name: "全市场成交额", color: "#6b4bc4", dec: 0, unit: "亿元", dash: true, compCode: "ALL_AMOUNT" },
    ],
  },
];

/** hover 浮层行：主值 + 各分量当日真实值，缺数显示 — 不补 0（A-AD12-07 / N-AD12-02）。 */
export function tipRows(
  meta: MicroCardMeta,
  point: { main: number | null; components: Record<string, number | null> },
): { name: string; color: string; text: string }[] {
  const fmt = (v: number | null, dec: number, unit: string) =>
    v == null || !Number.isFinite(v) ? "—" : v.toFixed(dec) + unit;
  const mainMeta = meta.series[0];
  const rows = [{ name: mainMeta.name, color: mainMeta.color, text: fmt(point.main, mainMeta.dec, mainMeta.unit) }];
  for (const s of meta.series.slice(1)) {
    const v = s.compCode ? point.components[s.compCode] ?? null : null;
    rows.push({ name: s.name, color: s.color, text: fmt(v, s.dec, s.unit) });
  }
  return rows;
}
