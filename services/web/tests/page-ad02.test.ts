/**
 * AD-02 预警规则配置符合性测试（dq-dev-loop Verifier · Verifier 独立验证 · dev-loop 第 4 轮 / 本期末条）
 *
 * 断言来源（设计基线，非实现自证）：
 *  - Spec §4.4 / spec.yaml 派生的封闭命题 A-AD02-01~06、N-AD02-01~03（D-19 / D-25）；
 *  - deploy/postgres/V20261129__macro_warn.sql：初始 AL-01~08 共 8 条，编号 AL-nn = 当前最大 + 1，
 *    指标须在 task.data_item 字典，零写回 macro_signal / confidence / 调仓；
 *  - 需求 §5.9.3 P10 + §5.2.4 R-AD-17：规则配置是 #datamgmt「预警规则」Tab 唯一写入口，
 *    下拉与数据项 Tab 同源、自由填写拒绝、触发条件为空拒绝、启停即时生效；
 *  - 本轮修复：前端必填校验「恒真」bug——默认类型新增与 AL-01/04/08 编辑保存不得被误拦截。
 *
 * 边界：仅本文件；import 走 ../src/services/...；不改业务代码、不改其他测试。
 * 有效性闸门：设 DQ_AD02_FIXTURE_DIR 指向 stub 源码根（只放被破坏的 warnrule.ts / page.tsx，
 * 未放文件回退真实源码），坏实现必须 FAIL；真实实现（不设该变量）必须 PASS。
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const ROOT = join(__dirname, ".."); // services/web
const REPO = join(ROOT, "..", ".."); // 仓库根
const FIXTURE = process.env.DQ_AD02_FIXTURE_DIR;

/** 源码读取：stub 目录优先，缺文件回退真实源码（有效性闸门用，不改业务代码）。 */
const source = (rel: string): string => {
  const p = FIXTURE ? join(FIXTURE, rel) : join(ROOT, rel);
  try {
    return readFileSync(p, "utf-8");
  } catch (e) {
    if (FIXTURE && (e as NodeJS.ErrnoException).code === "ENOENT") {
      return readFileSync(join(ROOT, rel), "utf-8");
    }
    throw e;
  }
};
const stripComments = (s: string): string =>
  s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
const svcSrc = (): string => stripComments(source("src/services/warnrule.ts"));
const pageSrc = (): string => stripComments(source("src/app/admin/datamgmt/page.tsx"));
const seedSql = (): string => source("../../deploy/postgres/V20261129__macro_warn.sql");

/** WarnRuleTab 组件片段（到 Condition 类型定义之前）。 */
const warnTabSrc = (): string => {
  const s = pageSrc();
  const i = s.indexOf("function WarnRuleTab()");
  expect(i, "WarnRuleTab 缺失").toBeGreaterThanOrEqual(0);
  const j = s.indexOf("type Condition =", i);
  return s.slice(i, j > 0 ? j : undefined);
};
/** RuleForm 组件片段（含必填校验），从函数定义到文件末尾。 */
const ruleFormSrc = (): string => {
  const s = pageSrc();
  const i = s.indexOf("function RuleForm(");
  expect(i, "RuleForm 缺失").toBeGreaterThanOrEqual(0);
  return s.slice(i);
};

// ── 从种子 SQL 解析初始规则（断言口径来自 SQL，不复制实现） ──
type Row = Record<string, unknown>;
function seedRulesFromSql(): Row[] {
  const sql = seedSql();
  const from = sql.indexOf("VALUES");
  const to = sql.indexOf("ON CONFLICT");
  expect(from, "种子 SQL 缺 VALUES").toBeGreaterThanOrEqual(0);
  expect(to, "种子 SQL 缺 ON CONFLICT").toBeGreaterThan(from);
  const body = sql.slice(from, to);
  const re = /\(\s*'(AL-\d+)'\s*,\s*'([^']+)'\s*,\s*'([^']+)'\s*,\s*'([^']*)'\s*,\s*'([^']+)'\s*,\s*(TRUE|FALSE)\s*\)/g;
  return [...body.matchAll(re)].map((m) => ({
    rule_code: m[1], indicator: m[2], rule_type: m[3],
    condition_json: m[4], level: m[5], enabled: m[6] === "TRUE",
  }));
}
function ruleRow(code: string, over: Partial<Row> = {}): Row {
  return {
    rule_code: code, indicator: "CPI", rule_type: "threshold",
    condition_json: JSON.stringify({ or: [{ op: ">", value: 1.2 }] }),
    level: "warn", enabled: true, ...over,
  };
}

// ── 服务层运行时：fake pg，内存表支持真实增删（不触真实 DB） ──
const H = vi.hoisted(() => ({
  rules: [] as Row[],
  dict: [] as Row[],
  signal: [] as Row[], // macro_signal 快照 fixture（服务不应触碰）
  calls: [] as string[],
  fail: "", // 注入 DB 异常，覆盖服务 catch 分支
}));
vi.mock("pg", () => ({
  Pool: class FakePool {
    async query(sql: string, params?: unknown[]) {
      H.calls.push(sql);
      const s = sql.replace(/\s+/g, " ").trim();
      if (H.fail && s.includes(H.fail)) throw new Error("injected db error");
      if (/^SELECT 1\b/i.test(s)) return { rows: [{ ok: 1 }], rowCount: 1 };
      if (/INSERT INTO signal\.macro_warn_rule/i.test(s)) {
        const [code, indicator, ruleType, cond, level, enabled] = params ?? [];
        H.rules.push({ rule_code: code, indicator, rule_type: ruleType, condition_json: cond, level, enabled });
        return { rows: [], rowCount: 1 };
      }
      if (/UPDATE signal\.macro_warn_rule/i.test(s)) {
        const [code, indicator, ruleType, cond, level, enabled] = params ?? [];
        const row = H.rules.find((r) => r.rule_code === code);
        if (!row) return { rows: [], rowCount: 0 };
        Object.assign(row, { indicator, rule_type: ruleType, condition_json: cond, level, enabled });
        return { rows: [], rowCount: 1 };
      }
      if (/DELETE FROM signal\.macro_warn_rule/i.test(s)) {
        const [code] = params ?? [];
        const i = H.rules.findIndex((r) => r.rule_code === code);
        if (i < 0) return { rows: [], rowCount: 0 };
        H.rules.splice(i, 1);
        return { rows: [], rowCount: 1 };
      }
      if (/FROM signal\.macro_warn_rule/i.test(s)) {
        return { rows: H.rules.map((r) => ({ ...r })), rowCount: H.rules.length };
      }
      if (/FROM signal\.macro_signal/i.test(s)) {
        return { rows: H.signal.map((r) => ({ ...r })), rowCount: H.signal.length };
      }
      if (/FROM task\.data_item/i.test(s)) {
        return { rows: H.dict.map((r) => ({ ...r })), rowCount: H.dict.length };
      }
      return { rows: [], rowCount: 0 };
    }
  },
}));

let warnrule: typeof import("../src/services/warnrule");

/** 已接入数据项字典（CPI 名称 = CPI 同比，供 A-AD02-05 回显断言）。 */
const DICT: Row[] = [
  { id: "CPI", name: "CPI 同比" },
  { id: "PMI", name: "制造业 PMI" },
  { id: "PPI", name: "PPI 同比" },
  { id: "M1M2_GAP", name: "M1-M2 剪刀差" },
  { id: "CRED_ENT_YOY", name: "企业中长贷同比" },
  { id: "PMI_ORDER", name: "PMI 新订单" },
  { id: "M2", name: "M2 同比" },
];
function seed(rules: Row[] = seedRulesFromSql()): void {
  H.rules = rules.map((r) => ({ ...r }));
  H.dict = DICT.map((r) => ({ ...r }));
  H.signal = [{ as_of: "2026-10-31", regime: "recovery", confidence: 0.72, equity_weight: 0.55 }];
  H.calls = [];
  H.fail = "";
}

beforeAll(async () => {
  vi.stubEnv("DATABASE_URL", "postgres://fake");
  warnrule = await import("../src/services/warnrule");
});
beforeEach(() => seed());

/**
 * spec-sync: r4 弹窗重写——触发条件改为单行文本框（效果图 alertRuleForm 2203 行），
 * 旧「结构化 isEmpty 必填校验块」（const isEmpty / cond.or.length === 0）已不存在；
 * 前端必填校验现为文本解析器口径：空文本拒绝 + textToCondition 解析失败拒绝保存。
 */
function frontEndRejectsBadCondition(): void {
  const src = ruleFormSrc();
  // 空触发条件文本 → 拒绝（保留「空触发条件拒绝」语义）
  expect(src, "空触发条件文本拒绝分支缺失").toContain("if (!cond.trim())");
  expect(src, "空触发条件拒绝缺提示文案").toContain("请填写触发条件");
  // 解析失败（textToCondition 返回错误文案字符串）→ 拒绝保存，不静默兜底
  expect(src, "触发条件未走 textToCondition 解析").toContain(
    "textToCondition(form.rule_type, cond)",
  );
  expect(src, "解析失败分支缺失（typeof parsed === \"string\" 须拒绝）").toContain(
    'if (typeof parsed === "string")',
  );
  // 解析器闸门：解析失败必须返回错误文案（fail），不得静默返回合法结构
  const parser = pageSrc();
  const pi = parser.indexOf("function textToCondition(");
  expect(pi, "textToCondition 解析器缺失").toBeGreaterThanOrEqual(0);
  const psrc = parser.slice(pi, parser.indexOf("/** 触发条件摘要", pi));
  expect(psrc, "解析器缺 fail 错误文案路径").toContain("无法解析触发条件");
}

// ─────────────────────────────────────────────────────────────
// §4.4 AD-02 正向命题 A-AD02-01~06
// ─────────────────────────────────────────────────────────────
describe("AD-02 §4.4 正向命题（A-AD02-01~06）", () => {
  // @spec A-AD02-01
  it("初始 AL-01~08 共 8 条：种子 SQL 与 getWarnRules 服务读取一致", async () => {
    const sql = seedSql();
    const codes = [...sql.matchAll(/'AL-(\d+)'/g)].map((m) => `AL-${m[1]}`);
    expect(new Set(codes).size, "编号有重复").toBe(8);
    expect([...codes].sort()).toEqual(
      Array.from({ length: 8 }, (_, i) => `AL-${String(i + 1).padStart(2, "0")}`),
    );
    expect((sql.match(/INSERT INTO signal\.macro_warn_rule/g) ?? []).length).toBe(1);
    const seeded = seedRulesFromSql();
    expect(seeded).toHaveLength(8);

    const d = await warnrule.getWarnRules();
    expect(d.available).toBe(true);
    expect(d.rules).toHaveLength(8);
    expect(d.rules.map((r) => r.ruleCode).sort()).toEqual([...codes].sort());
    expect(d.rules.find((r) => r.ruleCode === "AL-01")).toMatchObject({
      indicator: "CPI", ruleType: "threshold", level: "warn", enabled: true,
      condition: { or: [{ op: ">", value: 1.2 }] },
    });
    expect(d.rules.find((r) => r.ruleCode === "AL-03")).toMatchObject({
      indicator: "PMI", ruleType: "streak", level: "warn",
      condition: { op: ">=", value: 50, n: 3 },
    });
    // condition_json 以 JSONB 对象返回时同样正确映射（非字符串分支）
    seed([ruleRow("AL-01", { condition_json: { or: [{ op: ">", value: 1.2 }] } })]);
    expect((await warnrule.getWarnRules()).rules[0].condition).toEqual({ or: [{ op: ">", value: 1.2 }] });
  });

  // @spec A-AD02-02
  it("新增编号 = 当前最大编号 + 1，规则数 +1（编号有空洞时不按条数递增）", async () => {
    seed([ruleRow("AL-01"), ruleRow("AL-02"), ruleRow("AL-10")]); // count=3, max=10
    const before = (await warnrule.getWarnRules()).rules.length;
    const r = await warnrule.createRule({
      indicator: "PPI", rule_type: "threshold", condition: { or: [{ op: ">", value: 2 }] },
      level: "ref", enabled: true,
    });
    expect(r.ok, r.message).toBe(true);
    expect(r.ruleCode, "编号须按最大编号 +1，不是条数 +1").toBe("AL-11");
    const after = (await warnrule.getWarnRules()).rules;
    expect(after).toHaveLength(before + 1);
    expect(after.map((x) => x.ruleCode)).toContain("AL-11");
    // 静态闸门：编号由遍历求最大值生成，不是固定值
    const svc = svcSrc();
    expect(svc).toContain("SELECT rule_code FROM signal.macro_warn_rule");
    expect(svc).toMatch(/max\s*=\s*Math\.max\(max,\s*Number\(m\[1\]\)\)/);
    expect(svc).toMatch(/String\(max \+ 1\)\.padStart\(2, "0"\)/);
  });

  // @spec A-AD02-03
  it("确认删除 → 规则数 −1 且该编号节点数 = 0（前端走二次确认）", async () => {
    const before = (await warnrule.getWarnRules()).rules.length;
    const r = await warnrule.deleteRule("AL-04");
    expect(r.ok, r.message).toBe(true);
    const after = (await warnrule.getWarnRules()).rules;
    expect(after).toHaveLength(before - 1);
    expect(after.filter((x) => x.ruleCode === "AL-04")).toHaveLength(0);
    const tab = warnTabSrc();
    expect(tab, "删除确认弹窗缺失").toContain("确认删除");
    expect(tab, "删除未走二次确认").toContain("setConfirmDel(r)");
    expect(tab, "确认按钮未调用删除").toContain("doDelete(confirmDel)");
  });

  // @spec A-AD02-04
  // spec-sync: 轮 2 弹窗对齐（效果图 #datamgmt alertRuleForm 2189-2199 行）——
  // 指标下拉选项只显示已接入数据项名（{i.name}），不再显示「名称（编码）」双信息；
  // value 仍绑定字典 code，非字典历史规则回显原编码。
  it("指标 / 细项下拉选项集合 = task.data_item 字典（非硬编码，显示数据项名）", async () => {
    const d = await warnrule.getWarnRules();
    expect(d.indicators).toEqual(DICT.map((r) => ({ code: r.id, name: r.name })));
    const svc = svcSrc();
    expect(svc, "服务未查数据项字典").toContain("FROM task.data_item");
    const form = ruleFormSrc();
    expect(form, "下拉未绑定 indicators").toContain(
      "{indicators.map((i) => <option key={i.code} value={i.code}>{i.name}</option>)}",
    );
    // spec-sync: 选项不再拼接编码后缀
    expect(form, "选项不应显示「名称（编码）」").not.toContain("（{i.code}）");
    expect(form, "指标下拉被硬编码").not.toMatch(/<option value="(CPI|PMI|PPI|M2)"/);
  });

  // @spec A-AD02-05
  // spec-sync: 轮 2 弹窗对齐——「编号不可修改」横幅按效果图删除（编号只在弹窗标题
  // 「编辑预警规则 · AL-nn」中体现，弹窗不设效果图以外的元素）；指标下拉与表格列均显示字典名。
  it("编辑 AL-01 回显 CPI 同比（指标名来自字典；不设编号横幅）", async () => {
    const d = await warnrule.getWarnRules();
    const al01 = d.rules.find((r) => r.ruleCode === "AL-01")!;
    const ind = d.indicators.find((x) => x.code.toUpperCase() === al01.indicator.toUpperCase())!;
    expect(ind.name).toBe("CPI 同比");
    expect(al01.condition).toEqual({ or: [{ op: ">", value: 1.2 }] });
    const form = ruleFormSrc();
    expect(form, "表单初值未取自编辑行").toContain('indicator: initial?.indicator ?? ""');
    expect(form, "指标下拉未回显").toContain("value={form.indicator}");
    // spec-sync: 编号横幅删除——出现「编号不可修改」即 FAIL
    expect(form, "弹窗不得设「编号不可修改」横幅（效果图外元素）").not.toContain("编号不可修改");
    // spec-sync: 编号在弹窗标题行体现（编辑预警规则 · {ruleCode}）
    expect(form, "弹窗标题未含编号").toContain("编辑预警规则 · ");
    expect(form, "选项未显示字典名").toContain("{i.name}");
    const tab = warnTabSrc();
    // spec-sync: 指标列改为显示已接入数据项名，不在字典时回显原编码
    expect(tab, "指标列未渲染字典名").toContain("{ind ? ind.name : r.indicator}");
  });

  // @spec A-AD02-06
  it("每条规则含 规则类型 / 触发条件 / 级别 / 启用（字段齐备）", async () => {
    const d = await warnrule.getWarnRules();
    const keys = ["condition", "enabled", "indicator", "level", "ruleCode", "ruleType"].sort();
    for (const r of d.rules) {
      expect(Object.keys(r).sort(), `${r.ruleCode} 字段不齐`).toEqual(keys);
      expect(r.ruleType).toBeTruthy();
      expect(r.condition).toBeTypeOf("object");
      expect(["warn", "info", "ref"]).toContain(r.level);
      expect(r.enabled).toBeTypeOf("boolean");
    }
    const tab = warnTabSrc();
    for (const h of ["规则类型", "触发条件", "级别", "启用"]) {
      expect(tab, `表头缺 ${h}`).toContain(`<th>${h}</th>`);
    }
    const svc = svcSrc();
    expect(svc).toMatch(/SELECT rule_code, indicator, rule_type, condition_json, level, enabled/);
  });
});

// ─────────────────────────────────────────────────────────────
// §4.4 AD-02 反例命题 N-AD02-01~03
// ─────────────────────────────────────────────────────────────
describe("AD-02 §4.4 反例命题（N-AD02-01~03）", () => {
  // @spec N-AD02-01
  it("自由填写指标 → 抛错/拒绝，规则数不变", async () => {
    const before = (await warnrule.getWarnRules()).rules.length;
    const r = await warnrule.createRule({
      indicator: "FREE_TEXT", rule_type: "threshold", condition: { or: [{ op: ">", value: 1 }] },
      level: "warn", enabled: true,
    });
    expect(r.ok).toBe(false);
    expect(r.message).toContain("不在已接入数据项字典");
    expect((await warnrule.getWarnRules()).rules).toHaveLength(before);
    // 静态闸门：字典校验存在且被 create/update 同时调用（去掉即 FAIL）
    const svc = svcSrc();
    expect(svc).toContain("async function assertIndicatorInDict");
    expect((svc.match(/await assertIndicatorInDict\(db, indicator\)/g) ?? []).length,
      "create/update 必须都做字典校验").toBe(2);
    // 入参边界：空指标 / 非法类型 / 非法级别 → 拒绝，均不写库
    const badBodies: Parameters<typeof warnrule.createRule>[0][] = [
      { indicator: "", rule_type: "threshold", condition: { or: [{ op: ">", value: 1 }] }, level: "warn" },
      { indicator: "CPI", rule_type: "bogus", condition: { or: [{ op: ">", value: 1 }] }, level: "warn" },
      { indicator: "CPI", rule_type: "threshold", condition: { or: [{ op: ">", value: 1 }] }, level: "bogus" },
    ];
    for (const body of badBodies) {
      const rr = await warnrule.createRule(body);
      expect(rr.ok).toBe(false);
    }
  });

  // @spec N-AD02-02
  it("触发条件为空 → 拒绝且规则数不变；默认新增与 AL-01/04/08 编辑不被恒真校验误拦截", async () => {
    const before = (await warnrule.getWarnRules()).rules.length;
    // 后端：threshold 无子条件 → 拒绝，无 INSERT
    const bad = await warnrule.createRule({
      indicator: "CPI", rule_type: "threshold", condition: {}, level: "warn", enabled: true,
    });
    expect(bad.ok).toBe(false);
    expect(bad.message).toContain("阈值子条件");
    expect((await warnrule.getWarnRules()).rules).toHaveLength(before);
    expect(H.calls.filter((s) => /INSERT INTO signal\.macro_warn_rule/i.test(s))).toHaveLength(0);

    // spec-sync: r4 前端必填校验随弹窗重写改为文本解析器口径——空触发条件文本
    // 拒绝且不发请求（规则数不变语义保留），解析失败同样拒绝；结构化条件校验
    // 由后端 validateCondition 兜底（下方原有断言不变）。
    frontEndRejectsBadCondition();

    // 后端：AL-01/04/08 原样编辑保存不得被误拦截；合法条件校验放行
    const d = await warnrule.getWarnRules();
    for (const code of ["AL-01", "AL-04", "AL-08"]) {
      const row = d.rules.find((r) => r.ruleCode === code)!;
      const u = await warnrule.updateRule({
        rule_code: row.ruleCode, indicator: row.indicator, rule_type: row.ruleType,
        condition: row.condition, level: row.level, enabled: row.enabled,
      });
      expect(u.ok, `${code} 编辑保存被误拦截：${u.message}`).toBe(true);
    }
    // 后端按规则类型做结构校验：五类合法条件放行、空条件逐类拒绝（即 N-AD02-02 的服务侧兜底）
    expect(warnrule.validateCondition("threshold", { or: [{ op: ">", value: 1.2 }] })).toBeNull();
    expect(warnrule.validateCondition("threshold", { or: [] })).toContain("阈值");
    expect(warnrule.validateCondition("streak", { op: ">=", value: 50, n: 3 })).toBeNull();
    expect(warnrule.validateCondition("streak", { op: ">=", value: 50 })).toContain("期数");
    expect(warnrule.validateCondition("cum_change", { n: 3, pct: 1 })).toBeNull();
    expect(warnrule.validateCondition("cum_change", { n: 3 })).toContain("累计幅度");
    expect(warnrule.validateCondition("decline", { n: 2 })).toBeNull();
    expect(warnrule.validateCondition("decline", {})).toContain("期数");
    expect(warnrule.validateCondition("flip", {})).toBeNull();
    expect(warnrule.validateCondition("unknown", {})).toContain("未知规则类型");
    expect(warnrule.validateCondition("threshold", null)).toContain("不能为空");
    // 编辑侧边界：缺编号 / 规则不存在 → 拒绝，规则数不变
    const badEdit = await warnrule.updateRule({
      rule_code: "", indicator: "CPI", rule_type: "threshold",
      condition: { or: [{ op: ">", value: 1 }] }, level: "warn", enabled: true,
    });
    expect(badEdit.ok).toBe(false);
    expect(badEdit.message).toContain("规则编号缺失");
    const missing = await warnrule.updateRule({
      rule_code: "AL-99", indicator: "CPI", rule_type: "threshold",
      condition: { or: [{ op: ">", value: 1 }] }, level: "warn", enabled: true,
    });
    expect(missing.ok).toBe(false);
    const badType = await warnrule.updateRule({
      rule_code: "AL-01", indicator: "CPI", rule_type: "bogus",
      condition: {}, level: "warn", enabled: true,
    });
    expect(badType.ok).toBe(false);
    const badLevel = await warnrule.updateRule({
      rule_code: "AL-01", indicator: "CPI", rule_type: "threshold",
      condition: { or: [{ op: ">", value: 1 }] }, level: "bogus", enabled: true,
    });
    expect(badLevel.ok).toBe(false);
    expect((await warnrule.getWarnRules()).rules).toHaveLength(before);
  });

  // @spec N-AD02-03
  it("零写回：规则增删前后 macro_signal 快照逐字段全等；写 SQL 仅指向 macro_warn_rule", async () => {
    const snapBefore = H.signal.map((r) => ({ ...r }));
    const d0 = await warnrule.getWarnRules();
    const c = await warnrule.createRule({
      indicator: "PPI", rule_type: "threshold", condition: { or: [{ op: ">", value: 2 }] },
      level: "ref", enabled: true,
    });
    expect(c.ok, c.message).toBe(true);
    const del = await warnrule.deleteRule("AL-01");
    expect(del.ok, del.message).toBe(true);
    expect(H.signal.map((r) => ({ ...r })), "macro_signal 快照被改写").toEqual(snapBefore);
    expect(H.calls.filter((s) => /macro_signal/i.test(s)), "SQL 触碰 macro_signal").toHaveLength(0);

    const d1 = await warnrule.getWarnRules();
    expect(d1.rules).toHaveLength(d0.rules.length); // 增一删一
    expect(d1.rules.map((r) => r.ruleCode)).not.toContain("AL-01");
    expect(d1.rules.map((r) => r.ruleCode)).toContain("AL-09");

    const writes = H.calls.filter((s) => /\b(INSERT|UPDATE|DELETE|TRUNCATE)\b/i.test(s));
    expect(writes.length).toBeGreaterThan(0);
    for (const sql of writes) {
      expect(sql, `非法写回：${sql}`).toMatch(
        /\b(INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+signal\.macro_warn_rule\b/i,
      );
      expect(sql, `写回越界：${sql}`).not.toMatch(
        /macro_signal|confidence|equity_weight|regime|asset_alloc|style_tilt|调仓/i,
      );
    }
    const svc = svcSrc();
    expect(svc).not.toMatch(/(INSERT\s+INTO|UPDATE|DELETE\s+FROM|TRUNCATE)\s+signal\.macro_signal/i);
    expect(svc).not.toMatch(/confidence_delta|equity_weight|asset_alloc|style_tilt|macro_aux_signal/i);
    const tab = warnTabSrc();
    expect(tab).not.toMatch(/confidence|equity_weight|调仓|asset_alloc/i);

    // 异常路径：写库抛错被收敛为 ok:false，不产生任何越界写入
    const edit = await warnrule.getWarnRules();
    const al02 = edit.rules.find((r) => r.ruleCode === "AL-02")!;
    H.fail = "UPDATE signal.macro_warn_rule";
    const u2 = await warnrule.updateRule({
      rule_code: al02.ruleCode, indicator: al02.indicator, rule_type: al02.ruleType,
      condition: al02.condition, level: al02.level, enabled: al02.enabled,
    });
    expect(u2.ok).toBe(false);
    H.fail = "DELETE FROM signal.macro_warn_rule";
    expect((await warnrule.deleteRule("AL-03")).ok).toBe(false);
    H.fail = "";
    expect((await warnrule.deleteRule("")).ok).toBe(false);
    expect((await warnrule.deleteRule("AL-99")).ok).toBe(false);
    expect(H.signal.map((r) => ({ ...r })), "异常路径仍不得写回 macro_signal").toEqual(snapBefore);
  });
});

// ─────────────────────────────────────────────────────────────
// 轮 2 弹窗对齐（效果图 #datamgmt alertRuleForm 2189-2199 / openModal 2218-2224）
// spec-sync: 需求 §5.9.3 P10 AD-02·R-AD-17——「新增/编辑弹窗字段与构成以管理端效果图
// #datamgmt 为准」：指标/细项（显示已接入数据项名）、规则类型、触发条件、级别、启用
// （下拉），底部固定隔离说明（不写回 macro_signal）；不设编号横幅等效果图以外的元素。
// ─────────────────────────────────────────────────────────────
describe("轮 2 弹窗对齐（以效果图 alertRuleForm 为真源）", () => {
  // spec-sync: 编号横幅（「编号不可修改」）按效果图删除——出现即 FAIL
  it("弹窗无「编号不可修改」横幅等效果图以外元素", () => {
    const form = ruleFormSrc();
    expect(form, "不得出现「编号不可修改」横幅").not.toContain("编号不可修改");
    expect(form, "弹窗标题行须有 × 关闭（效果图 openModal）").toContain('aria-label="关闭"');
  });

  // spec-sync: r4 规则类型下拉按效果图 alertRuleForm（2202 行）固定五项：
  // 阈值突破 / 阈值 / 连续期 / 连续变化 / 符号翻转；「阈值」内部映射 threshold
  // （与阈值突破同构型）；「连续回落」不在下拉集合，仅编辑既有 decline 规则时
  // 临时追加（保存保持 decline，不静默改类型）。
  it("有规则类型下拉：选项为效果图五项（阈值映射 threshold；decline 编辑兼容）", () => {
    const form = ruleFormSrc();
    expect(form, "规则类型标签缺失").toContain("规则类型");
    expect(form, "规则类型未用下拉").toMatch(/规则类型\s*\n?\s*<select/);
    for (const t of ["阈值突破", "阈值", "连续期", "连续变化", "符号翻转"]) {
      expect(form, `规则类型下拉缺效果图选项 ${t}`).toContain(`label: "${t}"`);
    }
    // 「阈值」映射 threshold（与阈值突破同构型，编辑 AL-04/08 兼容）
    expect(form, "「阈值」未映射 threshold").toContain('{ label: "阈值", type: "threshold" }');
    // 「连续回落」不得常驻下拉，仅 decline 编辑时追加
    expect(form, "连续回落不得常驻下拉集合").not.toContain('{ label: "连续回落"');
    expect(form, "缺 decline 编辑兼容追加").toContain(
      'if (initial?.ruleType === "decline") typeOpts.push',
    );
  });

  // spec-sync: 启用由开关改为下拉（启用/停用两选项）
  it("启用为下拉：启用/停用两选项，value 绑定 enabled", () => {
    const form = ruleFormSrc();
    expect(form).toMatch(/启用\s*\n?\s*<select className="w-full" value=\{form\.enabled \? "1" : "0"\}/);
    expect(form).toContain('<option value="1">启用</option>');
    expect(form).toContain('<option value="0">停用</option>');
  });

  // spec-sync: 底部固定隔离说明（效果图 mtip 逐字对齐，含「不写回 macro_signal」）
  it("底部隔离说明存在：命中只在宏观页生成提醒日志，不写回 macro_signal", () => {
    const form = ruleFormSrc();
    expect(form, "底部缺 mtip 隔离说明").toContain('className="mtip"');
    expect(form, "隔离说明缺「不写回 macro_signal」").toContain("不写回 macro_signal");
    expect(form, "隔离说明缺「已接入的数据项」限定").toContain("已接入的数据项");
  });

  // spec-sync: r4 触发条件改为单行文本框（效果图 alertRuleForm 2203 行 type="text"，
  // placeholder「如：连续 3 期 ≥ 50」）——编辑回显走 conditionToText（condition JSON →
  // 人类可读文本），输入框 placeholder 走 COND_PLACEHOLDER；必填校验仍在（文本口径）。
  it("触发条件单行文本框：conditionToText 回显 / COND_PLACEHOLDER / 必填校验仍在", () => {
    const form = ruleFormSrc();
    expect(form, "触发条件未用单行文本框").toMatch(
      /触发条件 \*\s*\n?\s*<input[^>]*type="text"/,
    );
    expect(form, "编辑回显未走 conditionToText").toContain(
      "conditionToText(initial.ruleType, initial.condition)",
    );
    expect(form, "placeholder 未绑定 COND_PLACEHOLDER").toContain(
      "COND_PLACEHOLDER[form.rule_type]",
    );
    expect(form, "缺效果图基准 placeholder 文案").toContain("如：连续 3 期 ≥ 50");
    // 必填校验仍在：空触发条件拒绝（文本解析器口径）
    frontEndRejectsBadCondition();
  });
});
