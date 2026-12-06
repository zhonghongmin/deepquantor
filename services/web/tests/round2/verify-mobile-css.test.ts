/**
 * BUG-0001 · 430px 窄屏页头状态行与风控维度文字右侧裁切 —— 独立静态验证。
 *
 * 自包含：只读 src/app/globals.css 与 src/app/admin/micro/page.tsx 源码做断言，
 * 不启动 live server、不依赖其它测试文件的 fixture。
 *
 * 命题来源：micro-propositions.json 的 eligible 清单，仅绑定
 *   A-AD12-02 / A-AD12-03 / A-RISK-06（均为 weak=false、decision_id=D-25）。
 * 页头状态行 / hover 浮层的限宽断言是上述窄屏布局命题的结构守卫：
 * 同一 ≤560/≤900 断点内若状态行被 display:none 或固定宽度溢出，
 * 「每行卡片数」与「维度卡不重叠」在 430px 下就不成立。
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const CSS_PATH = join(__dirname, "..", "..", "src", "app", "globals.css");
const PAGE_PATH = join(__dirname, "..", "..", "src", "app", "admin", "micro", "page.tsx");

const css = () => readFileSync(CSS_PATH, "utf-8");
const page = () => readFileSync(PAGE_PATH, "utf-8");

function stripComments(s: string): string {
  return s.replace(/\/\*[\s\S]*?\*\//g, "");
}

function norm(s: string): string {
  return s.trim().replace(/\s+/g, " ");
}

/** 收集所有 @media (max-width: Npx) 块：同一阈值可能有多段（560/900 各两段）。 */
function mediaBlocks(maxPx: number): string[] {
  const source = stripComments(css());
  const re = /@media\s*\(\s*max-width:\s*(\d+)px\s*\)\s*\{/g;
  const out: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(source)) !== null) {
    if (Number(m[1]) !== maxPx) continue;
    let depth = 1;
    let i = re.lastIndex;
    while (i < source.length && depth > 0) {
      const ch = source[i];
      if (ch === "{") depth++;
      else if (ch === "}") depth--;
      i++;
    }
    out.push(source.slice(re.lastIndex, i - 1));
  }
  return out;
}

type Rule = { selectors: string[]; body: string };

function parseRules(block: string): Rule[] {
  const out: Rule[] = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(block)) !== null) {
    const sel = norm(m[1]);
    if (!sel || sel.startsWith("@")) continue;
    out.push({ selectors: sel.split(",").map(norm), body: m[2] });
  }
  return out;
}

function rulesFor(blocks: string[], selector: string): Rule[] {
  const target = norm(selector);
  const out: Rule[] = [];
  for (const block of blocks) {
    for (const rule of parseRules(block)) {
      if (rule.selectors.some((s) => s === target)) out.push(rule);
    }
  }
  return out;
}

function decl(rule: Rule): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of rule.body.split(";")) {
    const idx = part.indexOf(":");
    if (idx < 0) continue;
    const prop = part.slice(0, idx).trim().toLowerCase();
    if (prop) out[prop] = part.slice(idx + 1).trim();
  }
  return out;
}

describe("BUG-0001 · 430px 窄屏静态守卫（A-AD12-02 / A-AD12-03 / A-RISK-06）", () => {
  it("≤560px 断点存在：.content 留窄屏内边距，页头状态行 wrap 且可换行不隐藏", () => {
    // @spec A-AD12-03
    const blocks = mediaBlocks(560);
    expect(blocks.length, "globals.css 缺 @media (max-width: 560px)").toBeGreaterThan(0);

    const contentRules = rulesFor(blocks, ".content");
    expect(contentRules.length, "≤560 断点缺 .content 规则").toBeGreaterThan(0);
    expect(contentRules.some((r) => /padding:\s*12px\s+10px/.test(r.body))).toBe(true);

    const statusRules = rulesFor(blocks, "#micro .micro-status");
    expect(statusRules.length, "≤560 断点缺 #micro .micro-status 规则").toBeGreaterThan(0);
    expect(
      statusRules.some((r) => /flex-wrap:\s*wrap/.test(r.body) || /flex-flow:[^;]*wrap/.test(r.body)),
      "状态行必须 flex-wrap: wrap（不是 display:none 或纯裁切）",
    ).toBe(true);
    expect(statusRules.some((r) => /display:\s*none/.test(r.body)), "状态行不得 display:none").toBe(false);
    expect(statusRules.some((r) => (decl(r)["min-width"] ?? "") === "0")).toBe(true);

    const subRules = [
      ...rulesFor(blocks, "#micro .page-h .sec-sub"),
      ...rulesFor(blocks, "#micro .sec-bar .sec-sub"),
    ];
    expect(subRules.length).toBeGreaterThan(0);
    expect(
      subRules.some((r) => /overflow-wrap:\s*(anywhere|break-word)/.test(r.body)),
      "状态副标题需按片段换行，保证文字完整可读",
    ).toBe(true);
    expect(subRules.some((r) => /display:\s*none/.test(r.body))).toBe(false);

    const s = page();
    const at = s.indexOf('className="sec-sub micro-status"');
    expect(at, "page.tsx 页头须保留 sec-sub micro-status 状态行节点").toBeGreaterThanOrEqual(0);
    const statusBlock = s.slice(at, s.indexOf("</div>", at));
    expect((statusBlock.match(/<span>/g) ?? []).length, "状态行须含 5 个状态片段").toBe(5);
    expect(statusBlock).toContain("数据截至");
    expect(statusBlock).toContain("未总装");
  });

  it("≤900px .mt-grid2 恢复单列，宽屏两列与第 5 卡跨行基线不被破坏", () => {
    // @spec A-AD12-03
    const blocks = mediaBlocks(900);
    expect(blocks.length, "globals.css 缺 @media (max-width: 900px)").toBeGreaterThan(0);
    const gridRules = rulesFor(blocks, ".mt-grid2");
    expect(gridRules.length).toBeGreaterThan(0);
    expect(
      gridRules.some((r) => norm(decl(r)["grid-template-columns"] ?? "") === "1fr"),
      "≤900px .mt-grid2 必须 grid-template-columns: 1fr",
    ).toBe(true);
    expect(gridRules.some((r) => /display:\s*none/.test(r.body))).toBe(false);

    // @spec A-AD12-02
    expect(css()).toContain(".mt-grid2 { grid-template-columns: repeat(2, minmax(0, 1fr)); }");
    expect(css()).toContain(".mt-grid2 .mt-card:last-child { grid-column: 1/-1; }");
    const s = page();
    expect(s).toMatch(/className="grid mt-grid2 gap-4"\s+id="microTrendCards"/);
    expect(s.split("MICRO_CARDS_META.map").length - 1).toBe(1);
  });

  it("≤560px .rd-dims 为 2 列、第 5 维跨列，且无重叠定位", () => {
    // @spec A-RISK-06
    const blocks = mediaBlocks(560);
    const dims = rulesFor(blocks, ".rd-dims");
    expect(dims.length).toBeGreaterThan(0);
    expect(
      dims.some((r) => /^repeat\(\s*2\s*,/.test(norm(decl(r)["grid-template-columns"] ?? ""))),
      "≤560px .rd-dims 必须 repeat(2, minmax(0, 1fr))",
    ).toBe(true);

    // ≤560 同时继承 ≤900 的跨列规则，两档合并检查生效值。
    const spanRules = rulesFor([...mediaBlocks(560), ...mediaBlocks(900)], ".rd-dims .rd-dim:last-child");
    expect(spanRules.length).toBeGreaterThan(0);
    expect(
      spanRules.some((r) => norm(decl(r)["grid-column"] ?? "") === "1/-1"),
      "第 5 维须 grid-column: 1/-1 跨列",
    ).toBe(true);
    expect(spanRules.some((r) => norm(decl(r)["grid-column"] ?? "") === "auto")).toBe(false);

    expect(css()).not.toMatch(/\.rd-dim\s*\{[^}]*position:\s*absolute/);
    const rdDimRules = [
      ...rulesFor(blocks, ".rd-dim"),
      ...rulesFor(blocks, "#micro .rd-dim"),
    ];
    expect(rdDimRules.some((r) => (decl(r)["min-width"] ?? "") === "0")).toBe(
      true,
      "≤560 风控维度卡（含文字节点）须 min-width:0 防重叠裁切",
    );
    const s = page();
    expect(s).toContain('className="rd-dims" id="rdDims"');
    expect((s.match(/className=\{`rd-dim/g) ?? []).length).toBe(1);
  });

  it("≤560px .mt-grid2 .mt-lg 无固定像素 min-width，已重置为 0/100%", () => {
    // @spec A-AD12-02
    const blocks = mediaBlocks(560);
    const lgRules = [
      ...rulesFor(blocks, ".mt-grid2 .mt-lg"),
      ...rulesFor(blocks, "#micro .mt-grid2 .mt-lg"),
    ];
    expect(lgRules.length, "≤560 断点缺 .mt-grid2 .mt-lg 重置规则").toBeGreaterThan(0);
    expect(
      lgRules.some((r) => /\bmin-width:\s*\d+(?:\.\d+)?px/.test(r.body)),
      "窄屏 .mt-lg 不得保留 210px 之类固定宽度（会溢出 430px 视口）",
    ).toBe(false);
    expect(
      lgRules.some((r) => {
        const mw = norm(decl(r)["min-width"] ?? "");
        return mw === "0" || mw === "100%";
      }),
      "≤560 必须把 .mt-lg 重置为 min-width:0 或 100%",
    ).toBe(true);
  });

  it("≤560px hover 浮层 .mt-tip 有 max-width 限宽，防越界", () => {
    // @spec A-AD12-03
    const tips = rulesFor(mediaBlocks(560), "#micro .mt-tip");
    expect(tips.length, "≤560 断点缺 #micro .mt-tip 限宽规则").toBeGreaterThan(0);
    expect(
      tips.some((r) => Boolean(decl(r)["max-width"]) || /width:\s*min\(/.test(r.body)),
      ".mt-tip 须 max-width 或等价限宽",
    ).toBe(true);
    expect(tips.some((r) => (decl(r)["min-width"] ?? "") === "0")).toBe(true);
    expect(tips.some((r) => (decl(r)["box-sizing"] ?? "") === "border-box")).toBe(true);
  });
});
