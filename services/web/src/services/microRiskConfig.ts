/**
 * AD-12 五维风险分档配置纯函数模块（配置中心持久化未交付 · 本期配置注入）。
 *
 * 权威来源：《数据策略总文档》§3.2.3 / §3.2.3.1、《微观数据页开发 Spec》§3 / §4.3、
 * .dev-loop/state.json contract.risk_config（冻结契约）。默认 5 项逐字取自冻结契约，
 * 含第五维 crowd_conc（切点 P20/P40/P60/P80 = 50.57/52.86/56.32/60.18，结论「高」）。
 *
 * 只读纪律：本模块只有常量 + 纯函数，无 IO、无页面、无信号写回；
 * 综合系数 = base + 触发项数 × step，触发 = 结论档 ≥ trigger 且该维 on（A-RISK-04）。
 * 仅作风险提示强度展示，不出仓位（A-AD12-18 / N-AD12-19 口径边界）。
 */

export const RISK_KEYS = [
  "buffett",
  "fin_lev",
  "deal_lev",
  "erp",
  "crowd_conc",
] as const;
export type RiskKey = (typeof RISK_KEYS)[number];

export const RISK_LEVELS = ["极低", "低", "中", "高", "极高"] as const;
export type RiskLevel = (typeof RISK_LEVELS)[number];

/** high = 值越高风险越高；low = 值越低风险越高（股债性价比）。 */
export type RiskDir = "high" | "low";

/** 单维配置对象（camelCase 字段，与效果图 RISK_CFG 对齐；无展示文案字段）。 */
export interface RiskConfigItem {
  key: RiskKey;
  dir: RiskDir;
  expTier: RiskLevel;
  pctTier: RiskLevel;
  cuts: number[];
  unit: string;
  on: boolean;
}

/** 5 项出厂默认，逐字取自冻结契约 state.json contract.risk_config.default。 */
export const RISK_DEFAULT: RiskConfigItem[] = [
  { key: "buffett", dir: "high", expTier: "中", pctTier: "中", cuts: [64.0, 66.69, 73.65, 77.88], unit: "%", on: true },
  { key: "fin_lev", dir: "high", expTier: "低", pctTier: "极高", cuts: [1.96, 2.16, 2.25, 2.37], unit: "%", on: true },
  { key: "deal_lev", dir: "high", expTier: "中", pctTier: "极高", cuts: [4.38, 4.84, 5.56, 6.91], unit: "%", on: true },
  { key: "erp", dir: "low", expTier: "低", pctTier: "低", cuts: [5.05, 4.4, 3.9, 2.9], unit: "pct", on: true },
  { key: "crowd_conc", dir: "high", expTier: "高", pctTier: "高", cuts: [50.57, 52.86, 56.32, 60.18], unit: "%", on: true },
];

/** 叠加停用时 text 的冻结文案（A-RISK-05：逐字相等）。 */
export const RISK_OFF_TEXT = "未启用";

/** 综合风控叠加参数默认：基础 1.00 + 每项 0.20，触发档「高」及以上，启用。 */
export interface RiskAggConfig {
  base: number;
  step: number;
  trigger: RiskLevel;
  on: boolean;
}

export const RISK_AGG_DEFAULT: RiskAggConfig = {
  base: 1.0,
  step: 0.2,
  trigger: "高",
  on: true,
};

/** 双轨结论档：经验档与分位档取更保守（索引更大）者（A-RISK-01）。 */
export function riskFinalOf(config: RiskConfigItem): RiskLevel {
  const ei = Math.max(0, RISK_LEVELS.indexOf(config.expTier));
  const pi = Math.max(0, RISK_LEVELS.indexOf(config.pctTier));
  return RISK_LEVELS[Math.max(ei, pi)];
}

/** 近 10 年 5 档区间文案：high 按切点升序，low 反向映射（A-AD12-12 / A-RISK-04）。 */
export function riskRangesOf(config: RiskConfigItem): string[] {
  const c = config.cuts;
  const u = config.unit;
  const f = (n: number) => n.toFixed(2);
  if (config.dir === "high") {
    return [
      `< ${f(c[0])}${u}`,
      `${f(c[0])} ~ ${f(c[1])}${u}`,
      `${f(c[1])} ~ ${f(c[2])}${u}`,
      `${f(c[2])} ~ ${f(c[3])}${u}`,
      `≥ ${f(c[3])}${u}`,
    ];
  }
  return [
    `≥ ${f(c[0])}${u}`,
    `${f(c[1])} ~ ${f(c[0])}${u}`,
    `${f(c[2])} ~ ${f(c[1])}${u}`,
    `${f(c[3])} ~ ${f(c[2])}${u}`,
    `< ${f(c[3])}${u}`,
  ];
}

/** tiers 可传入结论档字符串、1~5 风险序号、含 level/risk 的对象，按配置顺序或 key 索引。 */
export type RiskTierInput =
  | RiskLevel
  | number
  | { key?: RiskKey; level?: RiskLevel; risk?: number; tier?: RiskLevel }
  | null
  | undefined;

export type RiskTiersInput =
  | readonly RiskTierInput[]
  | Partial<Record<RiskKey, RiskTierInput>>
  | Record<string, RiskTierInput>;

export interface RiskAggResult {
  coef: number;
  triggered: number;
  text: string;
  off: boolean;
}

function levelOf(raw: RiskTierInput): RiskLevel | null {
  if (raw == null) return null;
  if (typeof raw === "string") {
    return (RISK_LEVELS as readonly string[]).includes(raw) ? (raw as RiskLevel) : null;
  }
  if (typeof raw === "number") {
    return Number.isInteger(raw) && raw >= 1 && raw <= RISK_LEVELS.length
      ? RISK_LEVELS[raw - 1]
      : null;
  }
  if (typeof raw === "object") {
    if (raw.level != null) return levelOf(raw.level);
    if (raw.tier != null) return levelOf(raw.tier);
    if (raw.risk != null) return levelOf(raw.risk);
  }
  return null;
}

function tierAt(
  tiers: RiskTiersInput,
  cfg: RiskConfigItem,
  index: number,
): RiskLevel | null {
  if (Array.isArray(tiers)) {
    const byKey = tiers.find((t) => t != null && typeof t === "object" && t.key === cfg.key);
    return levelOf(byKey ?? tiers[index]);
  }
  if (tiers != null && typeof tiers === "object") {
    const rec = tiers as Record<string, RiskTierInput>;
    return levelOf(rec[cfg.key] ?? rec[String(index)]);
  }
  return levelOf(tiers as RiskTierInput);
}

/** 综合风控叠加（A-AD12-17/18、A-RISK-04/05）：停用返回 coef=base / triggered=0 / text 精确「未启用」。 */
export function riskAggOf(
  config: RiskConfigItem[] | RiskConfigItem,
  tiers: RiskTiersInput,
  agg: RiskAggConfig = RISK_AGG_DEFAULT,
): RiskAggResult {
  const items: RiskConfigItem[] = Array.isArray(config) ? config : [config];
  const effective = { ...RISK_AGG_DEFAULT, ...agg };
  if (effective.on === false) {
    return { coef: effective.base, triggered: 0, text: RISK_OFF_TEXT, off: true };
  }

  const need = Math.max(0, RISK_LEVELS.indexOf(effective.trigger));
  let triggered = 0;
  items.forEach((cfg, i) => {
    if (cfg.on === false) return;
    const lv = tierAt(tiers, cfg, i);
    if (lv != null && Math.max(0, RISK_LEVELS.indexOf(lv)) >= need) triggered += 1;
  });

  // 两位小数归一（1 + 3×0.2 的浮点尾差不得泄漏到响应/断言）。
  const coef = Number((effective.base + triggered * effective.step).toFixed(2));
  const text =
    `当前触发 ${triggered} 项（${effective.trigger}及以上）：` +
    `${effective.base.toFixed(2)} + ${triggered}×${effective.step.toFixed(2)} = ${coef.toFixed(2)}。` +
    `${items.length} 项均为风控过滤维度，仅提示风险、不出仓位信号。`;
  return { coef, triggered, text, off: false };
}
