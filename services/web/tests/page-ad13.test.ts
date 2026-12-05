/**
 * AD-13 数据支撑区符合性测试（dq-dev-loop Verifier · Verifier 独立验证）
 *
 * 断言来源（设计基线，非实现自证）：
 *  - Spec MD §4.2 派生的封闭命题 A-AD13-01~11 / N-AD13-01~05（decision_id D-19/D-25）；
 *  - 《需求文档》§5.9.3 P10 两区稿：「核心维度卡 4 张 + 验证层关键数据 6 项」、
 *    12 核心辅 / 20 验证细项清单、R-AD-18 缺数硬约束、走势防造假、发布时点置标题右侧且卡内无来源；
 *  - 《管理端效果图》#macro 卡片 JS：dim-top 内 dt-pub/dt-arrow 顺序、
 *    trend = up→「↑ 上行」/ dn→「↓ 下行」/ flat→「→ 走平」、末值 s-arrow/now-arrow 仅箭头。
 *
 * 本文件不改业务代码。有效性闸门：设 DQ_AD13_FIXTURE_DIR 指向对照 stub 目录可切换
 * 页面/服务源码根；坏实现必须 FAIL，真实实现（不设该变量）必须 PASS。
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const ROOT = join(__dirname, "..");
const FIXTURE = process.env.DQ_AD13_FIXTURE_DIR;
const source = (rel: string): string =>
  readFileSync(FIXTURE ? join(FIXTURE, rel) : join(ROOT, rel), "utf-8");
const stripComments = (s: string): string =>
  s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
const pageSrc = (): string => stripComments(source("src/app/admin/macro/page.tsx"));
const svcSrc = (): string => stripComments(source("src/services/macro.ts"));

// ── 设计基线常量（§5.9.3 P10 主/辅指标表 + 效果图 verifyItems，逐项冻结） ──
const CORE_SUBS: Record<string, string[]> = {
  growth: ["新订单", "生产", "新出口订单", "非制造业 PMI"],
  inflation: ["核心 CPI", "食品烟酒", "PPI 同比"],
  money: ["M1 同比", "M1−M2"],
  credit: ["居民同比", "企业同比", "政府同比"], // pbc_afre_stock 央行三部门映射
};
const VALID_SUBS: Record<string, string[]> = {
  ppi: ["生产资料", "生活资料", "采掘", "原材料", "加工工业"],
  profit: ["营业收入利润率", "产成品存货同比", "制造业利润同比"],
  fai: ["制造业", "基建", "房地产开发"],
  retail: ["商品零售", "餐饮收入", "汽车类", "家电类"],
  indva: ["采矿业", "制造业", "电力热力燃气及水"],
  trade: ["进口同比"], // spec-sync: R-AD-18 主指标不重复——trade 主指标即出口同比（走势本身），细项区只列进口同比
};
// 库内 0 行 8 项：核心 CPI 精确值 / 产成品存货 / 基建 / 汽车·家电 / 工增三大门类
const GAP_BY_KEY: Record<string, string[]> = {
  inflation: ["核心 CPI"],
  profit: ["产成品存货同比"],
  fai: ["基建"],
  retail: ["汽车类", "家电类"],
  indva: ["采矿业", "制造业", "电力热力燃气及水"],
};
const GAP_CODES = [
  "CPI_CORE", "IND_PROFIT_STOCK", "FAI_INFRA_YOY", "RETAIL_CAR_YOY", "RETAIL_APPL_YOY",
  "IND_VA_MINING_YOY", "IND_VA_MFG_YOY", "IND_VA_UTIL_YOY",
];
const ALL_CODES = [
  "PMI", "PMI_NM", "PMI_ORDER", "PMI_PROD", "PMI_EXP", "CPI", "CPI_CORE", "CPI_FOOD",
  "PPI", "M1", "M2", "TSF_STOCK", "CRED_HH_YOY", "CRED_ENT_YOY", "CRED_GOV_YOY",
  "PPI_PROD_YOY", "PPI_LIFE_YOY", "PPI_MINING_YOY", "PPI_RAWMAT_YOY", "PPI_PROC_YOY",
  "IND_PROFIT_YOY", "IND_PROFIT_MARGIN", "IND_PROFIT_STOCK", "IND_PROFIT_MFG_YOY",
  "FAI_YOY", "FAI_MFG_YOY", "FAI_INFRA_YOY", "FAI_REALTY_YOY",
  "RETAIL_YOY", "RETAIL_GOODS_YOY", "RETAIL_CATER_YOY", "RETAIL_CAR_YOY", "RETAIL_APPL_YOY",
  "IND_VA_YOY", "IND_VA_MINING_YOY", "IND_VA_MFG_YOY", "IND_VA_UTIL_YOY",
  "TRADE_EXP_YOY", "TRADE_IMP_YOY",
];
const P6 = ["2025-02", "2025-03", "2025-04", "2025-05", "2025-06", "2025-07"];

// ── 服务层运行时：mock pg，不触真实 DB（断言返回结构与数据纪律） ──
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

function mk(codes: string[], periods: string[] = P6, values?: number[]): Row[] {
  return codes.flatMap((code, ci) =>
    periods.map((p, i) => ({
      indicator_code: code,
      period: p,
      val: values ? values[i] : 10 + ci * 0.37 + i,
      yoy: null,
    })),
  );
}
function feed(rows: Row[]): void {
  H.handler = (sql: string) => {
    if (/macro_signal/.test(sql)) return [{ as_of: "2025-07-31" }];
    if (/macro_warn_hit/.test(sql)) return [];
    if (/macro_indicator/.test(sql)) return rows;
    return [];
  };
}
const fullRows = () => mk(ALL_CODES.filter((c) => !GAP_CODES.includes(c)));
const gapRows = () => mk(ALL_CODES.filter((c) => !GAP_CODES.includes(c)));

beforeAll(async () => {
  vi.stubEnv("DATABASE_URL", "postgres://fake");
  macro = await import("../src/services/macro");
});
beforeEach(() => {
  H.handler = null;
  H.calls = [];
});

// ─────────────────────────────────────────────────────────────
// §4.2 AD-13 验收命题 A-AD13-01~09
// ─────────────────────────────────────────────────────────────
describe("AD-13 §4.2 验收命题（A-AD13-01~09）", () => {
  // @spec A-AD13-01
  it("四张维度卡：DIM_META 恰 4 键、页面两处 grid-cols-4；服务返回 4 卡", async () => {
    const page = pageSrc();
    for (const k of ["growth", "inflation", "money", "credit"]) {
      expect(page, `维度卡 ${k} 缺失`).toContain(`${k}: {`);
    }
    expect((page.match(/grid grid-cols-4/g) ?? []).length, "核心卡与验证层各一处 grid-cols-4").toBeGreaterThanOrEqual(2);
    feed(fullRows());
    const d = await macro.getMacro();
    expect(d.series).toHaveLength(4);
    expect(d.series.map((s) => s.key)).toEqual(["growth", "inflation", "money", "credit"]);
  });

  // @spec A-AD13-02
  it("每卡折线期数 = 6：窗口由 CORE_N=6 约束，不足按实际期标注", async () => {
    const svc = svcSrc();
    expect(svc).toMatch(/const CORE_N = 6\b/);
    expect(svc).not.toMatch(/const CORE_N = 120\b/); // 数据库 120 期仅供回测，不得拉到展示层
    expect(svc).toMatch(/lastN\(map, CORE_N\)/);
    expect(pageSrc()).toContain('series!.values.length < 6 ? "（数据不足）"');
    feed(fullRows());
    const d = await macro.getMacro();
    for (const s of d.series) expect(s.values, `卡 ${s.key} 非 6 期`).toHaveLength(6);
  });

  // @spec A-AD13-03
  it("验证层关键数据 6 项：页面 6 项静态骨架 + 服务返回 ≥6 项", async () => {
    const page = pageSrc();
    expect((page.match(/key: "(ppi|profit|fai|retail|indva|trade)"/g) ?? []).length).toBe(6);
    for (const key of Object.keys(VALID_SUBS)) expect(page).toContain(`key: "${key}"`);
    feed(fullRows());
    const d = await macro.getMacro();
    expect(d.valid.length).toBeGreaterThanOrEqual(6);
    expect(d.valid.map((v) => v.key)).toEqual(Object.keys(VALID_SUBS));
  });

  // @spec A-AD13-04
  // spec-sync: 轮 2 展示口径（R-AD-18 + 效果图 #macro 卡片标题行）——标题行右侧只放发布时点，
  // 删除标题行方向箭头（dt-arrow）与「上行/下行/走平」文案；方向只在主指标末值 now-arrow、
  // 细项末值 s-arrow 以箭头字符呈现。dt-arrow 相关断言删除，末值箭头断言保留。
  it("每项含最新值 / 近 6 期方向 / 发布时点，发布时点置于标题右侧空白处", async () => {
    const page = pageSrc();
    expect(page).toContain('className="dim-top"');
    expect(page).toContain('<span className="dt-lag">{lag}</span>');
    // spec-sync: 标题行不得再出现 dt-arrow（方向箭头从标题行移除）
    expect(page).not.toContain("dt-arrow");
    expect(page).toContain('className="spk-now"');
    expect(page).toContain('className={`now-arrow ${arrow.cls}`}');
    expect(page).toContain('className="s-last"');
    expect(page).toContain('className={`s-arrow ${dirArrow(sub.values).cls}`}');
    const topStart = page.indexOf('className="dim-top"');
    expect(topStart).toBeGreaterThanOrEqual(0);
    // spec-sync: 标题行内只有 图标/名称/发布时点，无方向节点
    expect(page.slice(topStart, page.indexOf('className="spk-row"'))).not.toContain("arrow");
    feed(fullRows());
    const d = await macro.getMacro();
    for (const v of d.valid) {
      expect(v.mainValues.length, `${v.key} 无最新值序列`).toBeGreaterThanOrEqual(2);
      expect(v.asOf, `${v.key} 缺发布时点`).not.toBeNull();
      expect(v.subs.length, `${v.key} 无细项方向`).toBeGreaterThan(0);
    }
  });

  // @spec A-AD13-05
  it("不以「待发布」长期占位替代已接入细项：缺口保留行 + 空态 + 数据时点", async () => {
    const page = pageSrc();
    const svc = svcSrc();
    expect(page).not.toContain("待发布");
    expect(svc).not.toContain("待发布");
    expect(page).toContain("缺口 · 数据时点 —");
    expect(page).toContain('数据时点 ${asOf ?? "—"} · 缺数不兜底，保留卡片');
    for (const code of GAP_CODES) expect(svc, `库内 0 行码未纳入查询：${code}`).toContain(code);
    feed(gapRows());
    const d = await macro.getMacro();
    for (const [key, names] of Object.entries(GAP_BY_KEY)) {
      const container: { name: string; values: number[] }[] =
        key === "inflation"
          ? d.series.find((s) => s.key === key)!.subs
          : d.valid.find((v) => v.key === key)!.subs;
      for (const nm of names) {
        const sub = container.find((x) => x.name === nm);
        expect(sub, `${key}/${nm} 细项行被删除`).toBeDefined();
        expect(sub!.values, `${key}/${nm} 编造了数值`).toEqual([]);
      }
    }
  });

  // @spec A-AD13-06
  // spec-sync: 轮 2 展示口径（R-AD-18：标题行不设「上行 / 下行 / 走平」方向文案标签，
  // 方向只在主指标末值处以箭头呈现）——原「标题方向文案与效果图 dt-arrow 一致」断言删除/反转：
  // 方向文案节点数 = 0（标题行不得出现「上行/下行/走平」），末值箭头字符断言保留。
  it("方向仅以末值箭头呈现；标题行方向文案节点数 = 0，变化量文案节点数 = 0", () => {
    const page = pageSrc();
    // spec-sync: 「↑ 上行」「↓ 下行」「→ 走平」文案标签已删除——出现即 FAIL
    for (const txt of ["上行", "下行", "走平"]) expect(page, `标题行方向文案残留：${txt}`).not.toContain(txt);
    // 末值箭头字符保留：主指标 now-arrow 与细项 s-arrow 均以箭头字符呈现方向
    expect(page).toContain("{arrow.ch}");
    expect(page).toContain("{dirArrow(sub.values).ch}");
    for (const banned of ["较 6 个月前", "变化量", "+1.1", "较上月"]) {
      expect(page, `变化量文案残留：${banned}`).not.toContain(banned);
    }
    expect(page).not.toMatch(/较\s*\d+\s*个月前/);
  });

  // @spec A-AD13-07
  // spec-sync: R-AD-18「主指标不重复」——trade 卡走势即出口同比，细项区不再重复列出主指标行，
  // 验证细项 20 → 19、合计 32 → 31；进出口卡细项仅列进口同比（效果图 verifyItems 同口径）。
  it("细项清单完整：12 核心辅 + 19 验证细项 = 31 项逐项出现，缺 1 项即失败", async () => {
    const coreNames = Object.values(CORE_SUBS).flat();
    const validNames = Object.values(VALID_SUBS).flat();
    expect(coreNames).toHaveLength(12);
    expect(validNames).toHaveLength(19);
    expect([...coreNames, ...validNames]).toHaveLength(31);
    // spec-sync: 出口同比只在 trade 主指标（main），细项区不得重复出现
    const svc = svcSrc();
    expect(svc).not.toContain('name: "出口同比"');
    for (const n of [...coreNames, ...validNames]) {
      expect(svc, `服务层缺细项：${n}`).toContain(`name: "${n}"`);
    }
    feed(fullRows());
    const d = await macro.getMacro();
    for (const [key, names] of Object.entries(CORE_SUBS)) {
      expect(d.series.find((s) => s.key === key)!.subs.map((x) => x.name), `核心卡 ${key} 细项不齐`).toEqual(names);
    }
    for (const [key, names] of Object.entries(VALID_SUBS)) {
      expect(d.valid.find((v) => v.key === key)!.subs.map((x) => x.name), `验证卡 ${key} 细项不齐`).toEqual(names);
    }
  });

  // @spec A-AD13-08
  it("每细项近 6 期数值齐备；数据不足按实际期并标注，禁止无说明截断", async () => {
    expect(pageSrc()).toContain("（数据不足）");
    feed(fullRows());
    const d = await macro.getMacro();
    for (const s of d.series) {
      for (const sub of s.subs) {
        if (!GAP_BY_KEY[s.key]?.includes(sub.name)) {
          expect(sub.values, `${s.key}/${sub.name} 非 6 期`).toHaveLength(6);
        }
      }
    }
    for (const v of d.valid) {
      for (const sub of v.subs) {
        if (!GAP_BY_KEY[v.key]?.includes(sub.name)) {
          expect(sub.values, `${v.key}/${sub.name} 非 6 期`).toHaveLength(6);
        }
      }
    }
  });

  // @spec A-AD13-09
  it("发布时点齐备置于标题右侧；TRADE_EXP/IMP_YOY 带截至 2025-07 不伪装当月；口径来源不在卡片展示", async () => {
    const page = pageSrc();
    expect(page).not.toContain("来源");
    expect(page).not.toMatch(/\{[^{}\n]*\.source[^{}\n]*\}/); // source 仅留数据，不进 JSX
    expect((page.match(/lag: "次月/g) ?? []).length).toBeGreaterThanOrEqual(6);
    expect(page).toContain('lag: "次月 9–10 日"');
    expect(page).toContain('lag: "次月 7 日"');
    // 进出口主/辅序列最新只到 2025-07；asOf 取真实最后落库期，不取 now()
    feed(mk(["TRADE_EXP_YOY", "TRADE_IMP_YOY"], ["2025-02", "2025-03", "2025-04", "2025-05", "2025-06", "2025-07"], [1, 2, 3, 4, 5, 6]));
    const d = await macro.getMacro();
    const trade = d.valid.find((v) => v.key === "trade")!;
    expect(trade.asOf).toBe("2025-07");
    expect(trade.mainValues.map((x) => x.p)).toEqual(P6);
    expect(trade.mainValues.map((x) => x.v)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(svcSrc()).not.toMatch(/toISOString|new Date\(\)/); // 不伪装当月 / UTC 掉一天
  });
});

// ─────────────────────────────────────────────────────────────
// §4.2 AD-13 反例命题 N-AD13-01~05
// ─────────────────────────────────────────────────────────────
describe("AD-13 §4.2 反例命题（N-AD13-01~05）", () => {
  // @spec N-AD13-01
  it("补零 / 前值填充 / 外推任一出现即失败：缺期不生成顶点", async () => {
    const svc = svcSrc();
    for (const bad of ["补零", "前值填充", "外推", "fill(0)", "Array(6)"]) {
      expect(svc, `防造假禁用模式出现：${bad}`).not.toContain(bad);
    }
    feed(mk(["PMI"], ["2025-02", "2025-03", "2025-05", "2025-06", "2025-07"], [50, 51, 52, 53, 54]));
    const d = await macro.getMacro();
    const vals = d.series.find((s) => s.key === "growth")!.values;
    expect(vals.map((x) => x.p)).toEqual(["2025-02", "2025-03", "2025-05", "2025-06", "2025-07"]);
    expect(vals.map((x) => x.v)).toEqual([50, 51, 52, 53, 54]); // 无 0、无重复末值、无外推
  });

  // @spec N-AD13-02
  it("中间缺期折线断开：序列只含真实落库期，且折线在缺期处分段不直连", async () => {
    const page = pageSrc();
    expect(page).toContain("vals.map((v, i)"); // 折线只遍历真实落库值
    expect(page).not.toMatch(/new Array\(|Array\(\s*6\s*\)/);
    feed(mk(["PMI"], ["2025-02", "2025-03", "2025-05", "2025-06", "2025-07"], [50, 51, 52, 53, 54]));
    const d = await macro.getMacro();
    const vals = d.series.find((s) => s.key === "growth")!.values;
    expect(vals).toHaveLength(5);
    expect(vals.find((x) => x.p === "2025-04"), "缺期 2025-04 被补点").toBeUndefined();

    // 视觉层：§5.9.3 P10「中间缺失某期折线断开不直连」——折线须识别期次连续性，
    // 缺期处另起路径；禁止把全部真实点无条件单段 M+L 直连。
    const a = page.indexOf("function Spark(");
    const b = page.indexOf("function dirArrow", a);
    expect(a).toBeGreaterThanOrEqual(0);
    const spark = page.slice(a, b);
    expect(spark, "Spark 未消费期次 p，无法判断相邻期是否连续").toMatch(/\.p\b|period/);
    expect(spark, "折线单段直连：缺期处未断开").not.toMatch(/const line = pts\.map/);
  });

  // @spec N-AD13-03
  it("「环比」出现数 = 0", () => {
    expect(pageSrc()).not.toContain("环比");
    expect(svcSrc()).not.toContain("环比");
  });

  // @spec N-AD13-04
  it("只读隔离：macro.ts 对 macro_signal 仅 SELECT，命中前后快照逐字段全等", async () => {
    const svc = svcSrc();
    expect(svc).not.toMatch(/(INSERT\s+INTO|UPDATE|DELETE\s+FROM|TRUNCATE)\s+signal\.macro_signal/i);
    feed(fullRows());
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

  // @spec N-AD13-05
  it("卡片内「来源」字样节点数 = 0；发布时点位于标题行而非卡片底部独立行", () => {
    const page = pageSrc();
    expect(page).not.toContain("来源");
    expect(page).not.toMatch(/dt-pub|dt-src|card-foot|来源/);
    const topStart = page.indexOf('className="dim-top"');
    const spkStart = page.indexOf('className="spk-row"');
    expect(topStart).toBeGreaterThanOrEqual(0);
    expect(spkStart).toBeGreaterThan(topStart);
    expect(page.indexOf("dt-lag", topStart)).toBeLessThan(spkStart); // 在标题行内、折线之前
    expect(page.slice(spkStart)).not.toContain("dt-lag"); // 底部独立行无发布时点
  });

  // @spec A-AD13-10
  // spec-sync: 同比口径统一规则（需求文档 §5.9.3 2026-12-02）——每卡标题行含口径徽标，
  // 取值与 §5.9.3 口径表一致：官方有当月口径 → 当月同比；官方仅发累计（固投/利润）→ 累计同比（徽标文案从简，2026-12-02 修订）。
  it("每卡标题行含口径徽标且取值与需求文档 §5.9.3 口径表一致", () => {
    const page = pageSrc();
    // 徽标渲染节点：累计口径加 cum 实心琥珀类（与效果图 .cal-badge.cum 对齐）
    expect(page).toContain('cal-badge${cal.startsWith("累计") ? " cum" : ""}');
    expect(page).toContain('cal={meta.cal}>');            // 维度卡传入口径
    expect(page).toContain('cal={CAL_META[meta.key]}>');   // 验证层卡传入口径
    // 维度卡 4 张：growth 为 PMI 指数（当月值，非同比），其余当月同比
    expect(page).toMatch(/growth: \{[^}]*cal: "当月值"/);
    expect(page).toMatch(/inflation: \{[^}]*cal: "当月同比"/);
    expect(page).toMatch(/money: \{[^}]*cal: "当月同比"/);
    expect(page).toMatch(/credit: \{[^}]*cal: "当月同比"/);
    // 验证层 6 项（CAL_META）：与 §5.9.3 口径表逐卡一致
    expect(page).toContain('ppi: "当月同比"');
    expect(page).toContain('profit: "累计同比"');
    expect(page).toContain('fai: "累计同比"');
    expect(page).toContain('retail: "当月同比"');
    expect(page).toContain('indva: "当月同比"');
    expect(page).toContain('trade: "当月同比"');
  });

  // @spec A-AD13-11
  it("同卡内当月 / 累计混用 出现数 = 0：口径徽标每卡单一且仅合法口径集", () => {
    const page = pageSrc();
    // 徽标仅在 DimCard 渲染一处（每卡单一节点，无第二个口径源）
    expect((page.match(/cal-badge/g) ?? []).length).toBe(1);
    // 合法口径集：当月值 / 当月同比 / 累计同比（徽标文案从简，禁止其它表述）
    const legal = new Set(["当月值", "当月同比", "累计同比"]);
    // 维度卡：DIM_META 内 cal 字段每键单值
    const dimBlock = page.slice(page.indexOf("const DIM_META"), page.indexOf("};", page.indexOf("const DIM_META")));
    const dimCals = [...dimBlock.matchAll(/cal: "([^"]+)"/g)].map((m) => m[1]);
    expect(dimCals).toHaveLength(4);
    // 验证层卡：CAL_META 块内每键单值（避免误匹配 VALID_CLS 色类值）
    const calBlock = page.slice(page.indexOf("const CAL_META"), page.indexOf("};", page.indexOf("const CAL_META")));
    const validCals = [...calBlock.matchAll(/: "([^"]+)"/g)].map((m) => m[1]);
    expect(validCals).toHaveLength(6);
    const cals = [...dimCals, ...validCals];
    for (const c of cals) expect(legal.has(c), `非法口径文案：${c}`).toBe(true);
    // 累计徽标仅允许固投 / 利润两卡（官方仅发累计）；当月卡不得标累计
    expect(cals.filter((c) => c.startsWith("累计"))).toEqual(["累计同比", "累计同比"]);
  });
});
