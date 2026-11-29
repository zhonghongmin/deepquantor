import { getPool, probe } from "./db";
import { RULE_LEVELS, RULE_TYPES } from "../lib/warnrule-meta";

export { RULE_TYPES, RULE_LEVELS, RULE_TYPE_TXT, RULE_LEVEL_TXT } from "../lib/warnrule-meta";

/** AD-02 预警规则配置（R-AD-17）：#datamgmt「预警规则」Tab 唯一规则写入口。
 *
 * 铁律：
 * - 零写回（D-25）：仅读写 signal.macro_warn_rule，绝不触碰 signal.macro_signal
 *   与任何结论 / 配置 / 仓位字段；
 * - 指标来源（N-AD02-01）：indicator 必须存在于已接入数据项字典（task.data_item，
 *   与 #datamgmt 数据项 Tab 同源），自由填写 → 拒绝；
 * - 必填校验（N-AD02-02）：触发条件为空 → 拒绝且规则数不变；
 * - 编号规则：新增 = 当前最大编号 + 1（AL-nn），编辑不可改编号，删除经前端二次确认。
 */

const OPS = ["<", ">", "<=", ">="];

export interface WarnRuleRow {
  ruleCode: string;
  indicator: string;
  ruleType: string;
  condition: Record<string, unknown>;
  level: string;
  enabled: boolean;
}

export interface WarnRuleData {
  available: boolean;
  reason?: string;
  rules: WarnRuleRow[];
  /** 指标下拉同源：已接入数据项集合（A-AD02-04）。 */
  indicators: { code: string; name: string }[];
}

export async function getWarnRules(): Promise<WarnRuleData> {
  const p = await probe();
  if (!p.available) return { available: false, reason: p.reason, rules: [], indicators: [] };
  const db = getPool()!;
  const [rq, iq] = await Promise.all([
    db.query(
      `SELECT rule_code, indicator, rule_type, condition_json, level, enabled
         FROM signal.macro_warn_rule ORDER BY rule_code`,
    ),
    db.query(`SELECT id, name FROM task.data_item ORDER BY id`),
  ]);
  return {
    available: true,
    rules: rq.rows.map((r) => ({
      ruleCode: String(r.rule_code),
      indicator: String(r.indicator),
      ruleType: String(r.rule_type),
      condition: typeof r.condition_json === "string" ? JSON.parse(r.condition_json) : r.condition_json ?? {},
      level: String(r.level),
      enabled: Boolean(r.enabled),
    })),
    indicators: iq.rows.map((r) => ({ code: String(r.id), name: String(r.name) })),
  };
}

/** 条件校验（N-AD02-02）：按规则类型校验 condition 结构；非法返回错误文案。 */
export function validateCondition(ruleType: string, cond: unknown): string | null {
  if (cond == null || typeof cond !== "object") return "触发条件不能为空";
  const c = cond as Record<string, unknown>;
  const num = (v: unknown) => typeof v === "number" && Number.isFinite(v);
  if (ruleType === "flip") return null; // 符号翻转无条件参数，空对象合法
  if (ruleType === "threshold") {
    const or = c.or;
    if (!Array.isArray(or) || or.length === 0) return "阈值突破需至少一条阈值子条件";
    for (const cl of or) {
      const x = cl as Record<string, unknown>;
      if (!OPS.includes(String(x.op)) || !num(x.value)) return "阈值子条件须含合法 op 与数值";
    }
    return null;
  }
  if (ruleType === "streak") {
    if (!OPS.includes(String(c.op)) || !num(c.value) || !num(c.n) || (c.n as number) < 1)
      return "连续期须含合法 op、value 与期数 n（n ≥ 1）";
    return null;
  }
  if (ruleType === "cum_change") {
    if (!num(c.n) || (c.n as number) < 1 || !num(c.pct)) return "连续变化须含期数 n 与累计幅度 pct";
    return null;
  }
  if (ruleType === "decline") {
    if (!num(c.n) || (c.n as number) < 1) return "连续回落须含期数 n";
    return null;
  }
  return "未知规则类型";
}

/** 指标字典校验（N-AD02-01）：不在已接入数据项集合 → 拒绝。 */
async function assertIndicatorInDict(db: NonNullable<ReturnType<typeof getPool>>, indicator: string): Promise<void> {
  const q = await db.query(`SELECT id FROM task.data_item`);
  const dict = new Set(q.rows.map((r) => String(r.id).toUpperCase()));
  if (!dict.has(String(indicator).toUpperCase())) {
    throw new Error(`指标「${indicator}」不在已接入数据项字典，禁止自由填写（N-AD02-01）`);
  }
}

/** 新增规则：编号 = 当前最大编号 + 1（A-AD02-02）。 */
export async function createRule(body: {
  indicator: string; rule_type: string; condition: unknown; level: string; enabled?: boolean;
}): Promise<{ ok: boolean; message: string; ruleCode?: string }> {
  const db = getPool();
  if (!db) return { ok: false, message: "数据库不可用" };
  const { indicator, rule_type, condition, level, enabled = true } = body ?? {};
  try {
    if (!indicator) return { ok: false, message: "指标不能为空" };
    if (!(RULE_TYPES as readonly string[]).includes(rule_type)) return { ok: false, message: "规则类型非法" };
    if (!(RULE_LEVELS as readonly string[]).includes(level)) return { ok: false, message: "级别非法" };
    const condErr = validateCondition(rule_type, condition);
    if (condErr) return { ok: false, message: condErr };
    await assertIndicatorInDict(db, indicator);

    const q = await db.query(`SELECT rule_code FROM signal.macro_warn_rule`);
    let max = 0;
    for (const r of q.rows) {
      const m = /^AL-(\d+)$/.exec(String(r.rule_code));
      if (m) max = Math.max(max, Number(m[1]));
    }
    const code = `AL-${String(max + 1).padStart(2, "0")}`;
    await db.query(
      `INSERT INTO signal.macro_warn_rule (rule_code, indicator, rule_type, condition_json, level, enabled)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [code, String(indicator).toUpperCase(), rule_type, JSON.stringify(condition), level, enabled],
    );
    return { ok: true, message: `已新增 ${code}`, ruleCode: code };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : String(e) };
  }
}

/** 编辑规则（编号不可改）：启停即时生效走本入口（R-AD-17）。 */
export async function updateRule(body: {
  rule_code: string; indicator: string; rule_type: string; condition: unknown;
  level: string; enabled: boolean;
}): Promise<{ ok: boolean; message: string }> {
  const db = getPool();
  if (!db) return { ok: false, message: "数据库不可用" };
  const { rule_code, indicator, rule_type, condition, level, enabled } = body ?? {};
  try {
    if (!rule_code) return { ok: false, message: "规则编号缺失" };
    if (!(RULE_TYPES as readonly string[]).includes(rule_type)) return { ok: false, message: "规则类型非法" };
    if (!(RULE_LEVELS as readonly string[]).includes(level)) return { ok: false, message: "级别非法" };
    const condErr = validateCondition(rule_type, condition);
    if (condErr) return { ok: false, message: condErr };
    await assertIndicatorInDict(db, indicator);
    const r = await db.query(
      `UPDATE signal.macro_warn_rule
          SET indicator = $2, rule_type = $3, condition_json = $4, level = $5,
              enabled = $6, updated_at = now()
        WHERE rule_code = $1`,
      [rule_code, String(indicator).toUpperCase(), rule_type, JSON.stringify(condition), level, Boolean(enabled)],
    );
    return (r.rowCount ?? 0) > 0
      ? { ok: true, message: `已更新 ${rule_code}` }
      : { ok: false, message: `规则 ${rule_code} 不存在` };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : String(e) };
  }
}

/** 删除规则（前端已二次确认）。 */
export async function deleteRule(ruleCode: string): Promise<{ ok: boolean; message: string }> {
  const db = getPool();
  if (!db) return { ok: false, message: "数据库不可用" };
  try {
    if (!ruleCode) return { ok: false, message: "规则编号缺失" };
    const r = await db.query(`DELETE FROM signal.macro_warn_rule WHERE rule_code = $1`, [ruleCode]);
    return (r.rowCount ?? 0) > 0
      ? { ok: true, message: `已删除 ${ruleCode}` }
      : { ok: false, message: `规则 ${ruleCode} 不存在` };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : String(e) };
  }
}
