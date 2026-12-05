/**
 * AD-10 页面骨架符合性测试（dq-dev-loop Verifier · Verifier 独立验证）
 *
 * 断言来源：Spec §4.1 派生的封闭命题 A-AD10-01~08（decision_id=D-19），
 * 以及 SKILL.md 硬约束 3 的 design-baseline 断点与窄屏形态、Spec §3 字段白名单。
 * 效果图 #macro 锚点仅作口径补充：两区（① 数据支撑 / ② 命中日志）自上而下单列，
 * 每区 grid g4 卡片；窄屏卡片占满整行。
 *
 * 说明：本文件不修改业务代码。有效性闸门通过 DQ_AD10_FIXTURE_DIR 指向对照 stub
 * 目录实现——测试读取的文件根可切换，用于证明断言对坏实现会 FAIL（非空转）。
 * 真实运行不设该环境变量，读取 services/web 下真实实现。
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(__dirname, "..");
const FIXTURE = process.env.DQ_AD10_FIXTURE_DIR;
const source = (rel: string): string =>
  readFileSync(FIXTURE ? join(FIXTURE, rel) : join(ROOT, rel), "utf-8");

/** 剔除注释，避免注释中的「删除说明/禁用字段」污染源码级断言。 */
const stripComments = (s: string): string =>
  s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");

const pageSrc = (): string => stripComments(source("src/app/admin/macro/page.tsx"));
const svcSrc = (): string => stripComments(source("src/services/macro.ts"));
const cssSrc = (): string => stripComments(source("src/app/globals.css"));

/** 截取某个 @media (max-width) 块（到下一个 @media 或文件末尾），用于逐档断言。 */
function mediaBlock(css: string, width: number): string {
  const mark = `@media (max-width: ${width}px)`;
  const start = css.indexOf(mark);
  expect(start, `缺断点 @media (max-width: ${width}px)`).toBeGreaterThanOrEqual(0);
  const rest = css.slice(start + mark.length);
  const next = rest.indexOf("@media");
  return next === -1 ? rest : rest.slice(0, next);
}

// ─────────────────────────────────────────────────────────────
// §4.1 AD-10 页面骨架：封闭命题 A-AD10-01~08
// ─────────────────────────────────────────────────────────────
describe("AD-10 §4.1 封闭命题（A-AD10-01~08）", () => {
  // @spec A-AD10-01
  it("周期判定区节点数 = 0：旧结论 hero / 周期判定 / 资产配置区不得残留", () => {
    const s = pageSrc();
    for (const banned of ["周期判定", "当前结论", "result-hero", "mres-l", "mres-r", "资产配置", "配置比例"]) {
      expect(s, `旧区残留：${banned}`).not.toContain(banned);
    }
  });

  // @spec A-AD10-02
  it("周期回溯区节点数 = 0：周期回溯 / 回看历史批次不得残留", () => {
    const s = pageSrc();
    for (const banned of ["周期回溯", "回看历史批次", "⑤"]) {
      expect(s, `旧区残留：${banned}`).not.toContain(banned);
    }
  });

  // @spec A-AD10-03
  it("配置占比条节点数 = 0：配置占比 / 风格偏好 / 比例条 DOM 不得残留", () => {
    const s = pageSrc();
    for (const banned of ["配置占比", "风格偏好", "alloc-grid", "mres-bar", "mres-seg", "mres-alloc"]) {
      expect(s, `旧区残留：${banned}`).not.toContain(banned);
    }
  });

  // @spec A-AD10-04
  it("两区单列骨架：区级标题恰为 2 且顺序固定为①数据支撑→②命中日志", () => {
    const s = pageSrc();
    const h3 = s.match(/<h3\b/g) ?? [];
    expect(h3, "区级 section 标题数必须为 2").toHaveLength(2);
    expect(s).toContain("<h3>① 数据支撑</h3>");
    expect(s).toContain("<h3>② 指标监控预警命中日志</h3>");
    expect(s.indexOf("① 数据支撑")).toBeLessThan(s.indexOf("② 指标监控预警命中日志"));
  });

  // @spec A-AD10-05
  it("页头显示 data_as_of 且非 now()：页头绑定已落库 as_of，服务端无 toISOString/new Date()", () => {
    const page = pageSrc();
    expect(page).toContain("数据截至");
    expect(page).toContain("data!.dataAsOf");
    const svc = svcSrc();
    expect(svc).toContain("dataAsOf");
    expect(svc).not.toMatch(/toISOString|new Date\(\)/);
    // 本地时区格式化，避免 UTC 偏移掉一天（非 now() 冒充实时）
    expect(svc).toMatch(/getMonth\(\)/);
    expect(svc).toMatch(/getDate\(\)/);
  });

  // @spec A-AD10-06
  it("批次来自已落库批次：取 signal.macro_signal.as_of，页头渲染 data.batch", () => {
    const svc = svcSrc();
    expect(svc).toContain("SELECT as_of FROM signal.macro_signal ORDER BY as_of DESC LIMIT 1");
    expect(svc).toMatch(/batch\s*=\s*b\.as_of/);
    expect(pageSrc()).toContain("批次");
    expect(pageSrc()).toContain("data?.batch");
  });

  // @spec A-AD10-07
  it("四态齐备：加载 / 空 / 错误 / 无权限各有 UI 分支", () => {
    const s = pageSrc();
    for (const state of ["加载中", "暂无已落库数据", "数据加载失败", "无权限"]) {
      expect(s, `四态缺失：${state}`).toContain(state);
    }
  });

  // @spec A-AD10-08
  it("预测信号区节点数 = 0：预测信号 / ④ 不得残留", () => {
    const s = pageSrc();
    for (const banned of ["预测信号", "④"]) {
      expect(s, `旧区残留：${banned}`).not.toContain(banned);
    }
  });
});

// ─────────────────────────────────────────────────────────────
// 读字段白名单（Spec §3 / §5 隔离铁律）：不消费结论与配置字段
// ─────────────────────────────────────────────────────────────
describe("Spec §3 只读字段白名单", () => {
  it("macro.ts / page.tsx 均不含 regime / asset_alloc / equity_weight", () => {
    for (const [name, s] of [
      ["src/services/macro.ts", svcSrc()],
      ["src/app/admin/macro/page.tsx", pageSrc()],
    ] as const) {
      expect(s, `${name} 出现禁用字段`).not.toMatch(/regime|asset_alloc|equity_weight/);
    }
  });
});

// ─────────────────────────────────────────────────────────────
// 页面符合性：design-baseline §2 断点矩阵 + §3 窄屏硬形态
// （SKILL.md 硬约束 3：只锁结构关键字不算符合性，须逐档断言实际 CSS 规则）
// ─────────────────────────────────────────────────────────────
describe("design-baseline 断点与窄屏形态（页面符合性必测）", () => {
  it("8 档断点全部以 max-width 降级，禁止 min-width 顶替", () => {
    const css = cssSrc();
    for (const bp of [1420, 1100, 1080, 980, 900, 820, 760, 560]) {
      expect(css, `缺断点 ≤${bp}`).toContain(`@media (max-width: ${bp}px)`);
    }
    expect(css).not.toMatch(/@media\s*\(min-width/);
  });

  it("≤900 硬形态 1：侧栏固定抽屉 + navToggle 入口 + scrim 遮罩", () => {
    const b900 = mediaBlock(cssSrc(), 900);
    expect(b900).toContain("translateX(-100%)");
    expect(b900).toContain(".side.open");
    expect(b900).toContain(".scrim.show");
  });

  it("≤560 硬形态 2：stacktable — thead 隐藏 / data-l 标签 / 首列无标签", () => {
    const b560 = mediaBlock(cssSrc(), 560);
    expect(b560).toContain("table.stacktable thead { display: none; }");
    expect(b560).toContain("content: attr(data-l)");
    expect(b560).toContain("td:first-child::before { content: none; }");
  });

  it("≤560 本轮补强：.grid.grid-cols-4 .card.dim 必须占满整行（grid-column: 1 / -1）", () => {
    const b560 = mediaBlock(cssSrc(), 560);
    const norm = b560.replace(/\s+/g, " ");
    expect(norm, "≤560 缺 .grid.grid-cols-4 .card.dim 整行规则").toMatch(
      /\.grid\.grid-cols-4 \.card\.dim \{ grid-column: 1 \/ -1; \}/,
    );
  });

  it("补强规则非空转：page.tsx 确有 grid grid-cols-4 容器与 card dim 卡片", () => {
    const s = pageSrc();
    expect((s.match(/grid grid-cols-4/g) ?? []).length).toBeGreaterThanOrEqual(2);
    expect(s).toContain('className="card dim"');
  });
});
