import { getPool, probe } from "./db";

/** P6 投资建议（AD-08）：两段式（① 周期结论条 → ② 大类资产配置）。零计算，只读信号。 */
export interface AdviceData {
  available: boolean;
  reason?: string;
  stamp: string;
  signal: {
    asOf: string;
    regime: string;
    phase: string | null;
    moneyCredit: string | null;
    equityWeight: number | null;
    confidence: number | null;
    unconfirmed: boolean;
    assetAlloc: Record<string, number> | null;
    styleTilt: Record<string, string> | null;
    sayings: string[];
  } | null;
  drilldown: null; // 下钻理由链（RK 总装启用后接入；本期空态）
}

export async function getAdvice(): Promise<AdviceData> {
  const p = await probe();
  if (!p.available) return { available: false, reason: p.reason, stamp: now(), signal: null, drilldown: null };
  // 两区稿改造后 #macro 不再透出结论字段，#advice 直查 signal.macro_signal（只读，范围不变）
  const db = getPool()!;
  const sq = await db.query(
    `SELECT as_of, regime, money_credit, equity_weight, confidence, signal_json
       FROM signal.macro_signal ORDER BY as_of DESC LIMIT 1`,
  );
  const r = sq.rows[0];
  if (!r) return { available: true, stamp: now(), signal: null, drilldown: null };
  const j = (r.signal_json ?? {}) as Record<string, unknown>;
  const asOf = r.as_of instanceof Date
    ? `${r.as_of.getFullYear()}-${String(r.as_of.getMonth() + 1).padStart(2, "0")}-${String(r.as_of.getDate()).padStart(2, "0")}`
    : String(r.as_of);
  return {
    available: true,
    stamp: now(),
    signal: {
      asOf,
      regime: r.regime,
      phase: (j.phase as string | undefined) ?? null,
      moneyCredit: r.money_credit ?? null,
      equityWeight: r.equity_weight != null ? Number(r.equity_weight) : null,
      confidence: r.confidence != null ? Number(r.confidence) : null,
      unconfirmed: Boolean((j._meta as Record<string, unknown> | undefined)?.unconfirmed),
      assetAlloc: (j.asset_alloc as Record<string, number> | undefined) ?? null,
      styleTilt: (j.style_tilt as Record<string, string> | undefined) ?? null,
      sayings: (j.sayings as string[] | undefined) ?? [],
    },
    drilldown: null,
  };
}

function now(): string {
  return new Date().toISOString();
}
