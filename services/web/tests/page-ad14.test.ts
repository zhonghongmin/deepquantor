/**
 * AD-14 指标监控预警命中日志区符合性测试（dq-dev-loop Verifier · Verifier 独立验证 · dev-loop 第 3 轮）
 *
 * 断言来源（设计基线，非实现自证）：
 *  - Spec §4.3 / spec.yaml 派生的封闭命题 A-AD14-01~05、N-AD14-01~03（D-19 / D-25 / D-30）；
 *  - 《需求文档》§5.9.3 P10 两区稿：② 命中日志只读，规则与阈值在 #datamgmt 维护，
 *    缺数/待发布不判命中、不兜底 0 值，空态标「暂无命中记录」；
 *  - 《管理端效果图》#macro 日志 JS 2141–2153：.al-item.hit + .al-tag.{warn|info|ref}，
 *    warn 级行高亮（琥珀色左边框 + 浅底），5 字段 = 时间/规则编号/指标/触发情况/级别；
 *  - deploy/postgres/V20261129__macro_warn.sql：AL-01（CPI>1.2, warn）、
 *    AL-03（PMI≥50 连续 3 期, warn）；命中日志表 5 字段。
 *
 * 本文件不改业务代码、不改其他测试。有效性闸门：设 DQ_AD14_FIXTURE_DIR 指向 stub 源码根
 * （只放被破坏的 page.tsx / macro.ts，未放文件回退真实源码），坏实现必须 FAIL，
 * 真实实现（不设该变量）必须 PASS。
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const ROOT = join(__dirname, "..");
const FIXTURE = process.env.DQ_AD14_FIXTURE_DIR;
const source = (rel: string): string => {
  const p = FIXTURE ? join(FIXTURE, rel) : join(ROOT, rel);
  try {
    return readFileSync(p, "utf-8");
  } catch (e) {
    if (FIXTURE && (e as NodeJS.ErrnoException).code === "ENOENT") {
      return readFileSync(join(ROOT, rel), "utf-8"); // stub 未覆盖的文件回退真实源码
    }
    throw e;
  }
};
const stripComments = (s: string): string =>
  s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
const pageSrc = (): string => stripComments(source("src/app/admin/macro/page.tsx"));
const svcSrc = (): string => stripComments(source("src/services/macro.ts"));
const cssSrc = (): string => source("src/app/globals.css");
/** ② 区渲染片段（从区级标题到文件末尾，含空态分支与命中日志列表）。 */
const section2 = (): string => {
  const s = pageSrc();
  const i = s.indexOf("② 指标监控预警命中日志");
  expect(i, "② 区标题缺失").toBeGreaterThanOrEqual(0);
  return s.slice(i);
};

// ── 设计基线常量（§4.3 命题 + 效果图 #macro JS 2141–2153，逐项冻结） ──
/** 日志 5 字段：时间 / 规则编号 / 指标 / 触发情况 / 级别（A-AD14-03）。 */
const LOG_FIELDS = ["time", "ruleCode", "indicator", "detail", "level"] as const;
/** ② 区禁止出现的配置入口节点（A-AD14-01）。 */
const CONFIG_BANNED = ["新增规则", "编辑规则", "删除规则", "规则类型", "触发条件", "启用", "保存配置", "配置入口"];
/** ② 区禁止出现的规则表结构（A-AD14-02）。 */
const RULE_TABLE_MARKERS = ["<table", "规则表", "warn-rule", "rule-t"];
/** 日频隔离禁用词（N-AD14-03，D-30 后移本期不实现）。 */
const DAILY_BANNED = ["DR001", "量价背离", "税期", "高频印证", "dr001_extreme", "credit_derived_suspect"];

// ── 服务层运行时：mock pg，不触真实 DB（断言返回结构与零写回） ──
type Row = Record<string, unknown>;
const H = vi.hoisted(() => ({
  handler: null as null | ((sql: string) => Row[]),
  calls: [] as string[],
}));
vi.mock("pg", () => ({
  Pool: class FakePool {
    async query(sql: string) {
      H.calls.push(sql);
      const rows = H.handler ? H.handler(sql) : [];
      return { rows, rowCount: rows.length };
    }
  },
}));
let macro: typeof import("../src/services/macro");

const BATCH = "2026-10-31";
function feed(hits: Row[] = []): void {
  H.handler = (sql: string) => {
    if (/macro_signal/.test(sql)) return [{ as_of: BATCH }];
    if (/macro_warn_hit/.test(sql)) return hits;
    return [];
  };
}
function hitRow(over: Partial<Row> = {}): Row {
  return {
    hit_time: "2026-11-15 10:00",
    rule_code: "AL-01",
    indicator: "CPI",
    detail: "CPI 1.3 触发阈值（>1.2）",
    level: "warn",
    ...over,
  };
}

beforeAll(async () => {
  vi.stubEnv("DATABASE_URL", "postgres://fake");
  macro = await import("../src/services/macro");
});
beforeEach(() => {
  H.handler = null;
  H.calls = [];
});

// ─────────────────────────────────────────────────────────────
// §4.3 AD-14 正向命题 A-AD14-01~05
// ─────────────────────────────────────────────────────────────
describe("AD-14 §4.3 正向命题（A-AD14-01~05）", () => {
  // @spec A-AD14-01
  it("② 区配置入口节点数 = 0：无新增/编辑/删除/保存按钮，仅只读说明", () => {
    const sec = section2();
    for (const bad of CONFIG_BANNED) {
      expect(sec, `② 区出现配置入口：${bad}`).not.toContain(bad);
    }
    expect(sec, "② 区出现按钮节点").not.toMatch(/<button\b/);
    expect(sec, "② 区出现指向 #datamgmt 的链接入口").not.toMatch(/<a\s+href=["'][^"']*datamgmt/);
    // 规则维护只在只读说明文字中指向 #datamgmt，不构成可点击配置入口
    expect(sec).toContain("只读");
    expect(sec).toContain("预警规则配置");
  });

  // @spec A-AD14-02
  it("② 区规则表节点数 = 0：无 table / 规则表头 / 启停列，仅命中日志列表", () => {
    const sec = section2();
    for (const bad of RULE_TABLE_MARKERS) {
      expect(sec, `② 区出现规则表结构：${bad}`).not.toContain(bad);
    }
    expect(sec, "② 区出现表头").not.toMatch(/<thead\b/);
    expect(sec).toContain('className="alert-log"');
  });

  // @spec A-AD14-03
  it("日志 5 字段齐全：时间/规则编号/指标/触发情况/级别（服务映射 + 页面渲染）", async () => {
    const sec = section2();
    // 页面渲染侧：效果图 #macro JS 2141–2153 的 5 字段节点
    expect(sec).toContain('<span className="al-time">{h.time}</span>');
    expect(sec).toContain('<span className="mono">{h.ruleCode}</span>');
    expect(sec).toContain("<b>{h.indicator}</b> {h.detail}");
    expect(sec).toContain('className={`al-tag ${lvCls}`}');
    // 服务映射侧：SELECT 五列 → 五个字段
    const svc = svcSrc();
    expect(svc).toMatch(/SELECT to_char\(hit_time[\s\S]*rule_code, indicator, detail, level/);
    feed([hitRow()]);
    const d = await macro.getMacro();
    expect(d.hitLog).toHaveLength(1);
    expect(Object.keys(d.hitLog[0]).sort()).toEqual([...LOG_FIELDS].sort());
    expect(d.hitLog[0]).toEqual({
      time: "2026-11-15 10:00",
      ruleCode: "AL-01",
      indicator: "CPI",
      detail: "CPI 1.3 触发阈值（>1.2）",
      level: "warn",
    });
  });

  // @spec A-AD14-04
  it("CPI 1.3% → AL-01 命中日志 1 条且 warn 级高亮（al-item.hit + al-tag.warn）", async () => {
    // 服务：AL-01（CPI>1.2, warn）命中 1 条
    feed([hitRow({ rule_code: "AL-01", indicator: "CPI", detail: "CPI 1.3 触发阈值（>1.2）", level: "warn" })]);
    const d = await macro.getMacro();
    expect(d.hitLog).toHaveLength(1);
    expect(d.hitLog[0].ruleCode).toBe("AL-01");
    expect(d.hitLog[0].level).toBe("warn");
    expect(d.hitLog[0].detail).toContain("1.3");
    // 页面渲染侧：warn → 追加 hit 类高亮，级别令牌 warn=预警
    const sec = section2();
    expect(sec, "warn 级未加 hit 高亮类").toContain('className={`al-item${h.level === "warn" ? " hit" : ""}`}');
    expect(sec).toContain('{ warn: "预警", info: "提示", ref: "参考" }');
    expect(sec).toContain('h.level === "warn" ? "warn" : h.level === "ref" ? "ref" : "info"');
    // 效果图 #macro JS 2141–2153 / CSS：warn 高亮为琥珀色左边框 + 浅底
    const css = cssSrc();
    expect(css).toContain(".al-item.hit { border-left: 3px solid var(--amber); background: #fffdf8; }");
    expect(css).toContain(".al-tag.warn { background: #fff7e6; color: #b26a00; }");
  });

  // @spec A-AD14-05
  it("PMI 连续 3 期 ≥50 → AL-03 命中日志 1 条（规则编号/指标/触发情况正确渲染）", async () => {
    feed([hitRow({
      rule_code: "AL-03",
      indicator: "PMI",
      detail: "PMI 连续 3 期 >=50（末值 50.4）",
      level: "warn",
    })]);
    const d = await macro.getMacro();
    expect(d.hitLog).toHaveLength(1);
    expect(d.hitLog[0].ruleCode).toBe("AL-03");
    expect(d.hitLog[0].indicator).toBe("PMI");
    expect(d.hitLog[0].detail).toMatch(/连续 3 期/);
    // 页面用字段变量渲染，AL-03 与 AL-01 同款，不硬编码单条规则
    const sec = section2();
    expect(sec).toContain("{h.ruleCode}");
    expect(sec).toContain("{h.indicator}");
    expect(sec).toContain("{h.detail}");
    expect(sec, "命中行硬编码了 AL-01").not.toContain('"AL-01"');
  });
});

// ─────────────────────────────────────────────────────────────
// §4.3 AD-14 反例命题 N-AD14-01~03
// ─────────────────────────────────────────────────────────────
describe("AD-14 §4.3 反例命题（N-AD14-01~03）", () => {
  // @spec N-AD14-01
  it("缺数态：0 行 → 「暂无命中记录」+ 说明，不造数、不出现 0 值兜底", async () => {
    const sec = section2();
    expect(sec).toContain('title="暂无命中记录"');
    expect(sec).toContain("预警命中引擎接入后展示");
    expect(sec).toContain("缺数不兜底 0 值");
    expect(sec).toContain('(data?.hitLog ?? []).length === 0 ?');
    expect(sec).toContain('data!.hitLog.map((h, k) =>');
    // 空表 / 表异常 → 空数组，不造数、不回落 0 值
    feed([]);
    expect((await macro.getMacro()).hitLog).toEqual([]);
    H.handler = (sql: string) => {
      if (/macro_signal/.test(sql)) return [{ as_of: BATCH }];
      if (/macro_warn_hit/.test(sql)) throw new Error("relation does not exist");
      return [];
    };
    expect((await macro.getMacro()).hitLog).toEqual([]);
    // 页面与服务均无兜底值 / 假命中行
    const svc = svcSrc();
    for (const bad of ["hitLog: [{", "假命中", "mockHit", "示例命中", "|| 0", "?? 0"]) {
      expect(sec, `② 区出现兜底/造数：${bad}`).not.toContain(bad);
      expect(svc, `服务层出现兜底/造数：${bad}`).not.toContain(bad);
    }
  });

  // @spec N-AD14-02
  it("零写回：macro.ts 对 signal.macro_signal 仅 SELECT，命中前后快照逐字段全等", async () => {
    const svc = svcSrc();
    expect(svc).not.toMatch(/(INSERT\s+INTO|UPDATE|DELETE\s+FROM|TRUNCATE)\s+signal\.macro_signal/i);
    expect(svc).not.toMatch(/(INSERT\s+INTO|UPDATE|DELETE\s+FROM|TRUNCATE)\s+signal\.macro_warn_hit/i);
    feed([hitRow()]);
    const before = await macro.getMacro();
    const after = await macro.getMacro();
    expect(after).toEqual(before);
    const sigCalls = H.calls.filter((s) => /macro_signal/.test(s));
    expect(sigCalls.length).toBeGreaterThan(0);
    for (const sql of sigCalls) {
      expect(sql.trim(), `macro_signal 非只读 SQL：${sql}`).toMatch(/^\s*SELECT\b/i);
      expect(sql).not.toMatch(/\b(INSERT|UPDATE|DELETE|TRUNCATE)\b/i);
    }
  });

  // @spec N-AD14-03
  it("日频隔离：页面无 DR001/量价背离/税期/高频印证 日频行，服务只查月频命中表", async () => {
    const page = pageSrc();
    for (const bad of DAILY_BANNED) {
      expect(page, `页面出现日频行：${bad}`).not.toContain(bad);
    }
    expect(page).not.toMatch(/macro_aux_signal|hf_check|warn_flags/);
    const svc = svcSrc();
    expect(svc).not.toMatch(/macro_aux_signal|hf_check|warn_flags|DR001/);
    feed([hitRow()]);
    await macro.getMacro();
    const hitCalls = H.calls.filter((s) => /macro_warn_hit/.test(s));
    expect(hitCalls.length).toBeGreaterThan(0);
    for (const sql of hitCalls) {
      expect(sql).toContain("signal.macro_warn_hit");
      expect(sql).not.toMatch(/DR001|量价背离|税期|高频印证/i);
    }
  });
});
