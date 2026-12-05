/**
 * P10 页头「⟳ 更新数据」+ 手动增量更新 API 符合性测试（dq-dev-loop Verifier · Verifier 独立验证 · 轮 2）
 *
 * 断言来源（设计基线，非实现自证）：
 *  - 《需求文档》§5.9.3 P10（dq_docs 需求文档.fresh.md 826-866 行）手动增量更新段：
 *    页头「⟳ 更新数据」按钮触发宏观采集三管线（macro-indicators / macro-aux / macro-valid）
 *    增量更新；采集完成后页头数据截至与卡片即时刷新；R-AD-7 增量口径由 CLI 保证。
 *  - 《管理端效果图》#macro 页头 916-918 行：btn#macroUpdate 文案「⟳ 更新数据」。
 *  - route 职责边界：只触发采集子进程写库入口，route 自身零写库（job_instance 由 CLI 内
 *    PostgresStatusSink 自写）；更新任务在数据管理页「定时任务」Tab 同链路可查（非新增第二调度源）。
 *  - R-AD-18 主指标不重复：trade 卡走势即出口同比，细项区只列进口同比。
 *
 * 本文件不改业务代码。有效性闸门：设 DQ_UPDATE_FIXTURE_DIR 指向 stub 源码根
 * （只放被破坏的 page.tsx / route.ts / macro.ts，未放文件回退真实源码），坏实现必须 FAIL。
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(__dirname, "..");
const FIXTURE = process.env.DQ_UPDATE_FIXTURE_DIR;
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
/** 剔除注释，避免注释中的「禁用词」污染源码级断言。 */
const stripComments = (s: string): string =>
  s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");

const pageSrc = (): string => stripComments(source("src/app/admin/macro/page.tsx"));
const routeSrc = (): string => stripComments(source("src/app/api/macro/update/route.ts"));
const svcSrc = (): string => stripComments(source("src/services/macro.ts"));

// ─────────────────────────────────────────────────────────────
// 页头「⟳ 更新数据」按钮（效果图 #macro 916-918：btn#macroUpdate）
// ─────────────────────────────────────────────────────────────
describe("页头「⟳ 更新数据」按钮（macroUpdate）", () => {
  it("按钮存在：id=macroUpdate，文案「⟳ 更新数据」，点击触发 /api/macro/update", () => {
    const page = pageSrc();
    expect(page, "页头缺更新按钮").toContain('id="macroUpdate"');
    expect(page, "按钮文案缺失").toContain("⟳ 更新数据");
    expect(page, "未调用更新 API").toContain('apiPost("/api/macro/update")');
  });

  it("点击态与并发保护：采集中禁用按钮且文案切换；成功后 refetch /api/macro", () => {
    const page = pageSrc();
    expect(page, "点击态文案缺失").toContain("⟳ 采集中…");
    expect(page, "采集中按钮未禁用").toContain('disabled={updating}');
    expect(page, "并发未保护（updating 时可重复点击）").toContain("if (updating) return;");
    expect(page, "成功后未 refetch").toContain('apiGet<MacroData>("/api/macro")');
  });

  it("错误态可重试：失败显示错误信息并提供「重试」入口", () => {
    const page = pageSrc();
    expect(page).toContain("{updErr &&");
    expect(page).toContain('onClick={runUpdate}>重试</button>');
    expect(page).toContain("setUpdErr");
    expect(page).toContain("setUpdating(false)"); // finally 复位，重试可用
  });
});

// ─────────────────────────────────────────────────────────────
// /api/macro/update route：只触发子进程、零写库、三管线、超时
// ─────────────────────────────────────────────────────────────
describe("api/macro/update route 职责边界", () => {
  it("只 spawn 子进程触发采集：走 child_process execFile，不 import pg / 不建连接池", () => {
    const route = routeSrc();
    expect(route, "未通过子进程触发 CLI").toContain('from "child_process"');
    expect(route).toContain("execFile");
    expect(route).toContain("-m");
    expect(route).toContain('"dq.cli"');
    for (const banned of ['from "pg"', "getPool", "new Pool", "db.query"]) {
      expect(route, `route 直接触库：${banned}`).not.toContain(banned);
    }
  });

  it("零写库：route 源码不含任何 INSERT / UPDATE / DELETE / TRUNCATE SQL", () => {
    const route = routeSrc();
    expect(route, "route 出现写库 SQL（job_instance 由 CLI 内 Sink 自写）").not.toMatch(
      /\b(INSERT|UPDATE|DELETE|TRUNCATE)\b/i,
    );
  });

  it("三管线 job 名齐全且顺序固定：macro-indicators → macro-aux → macro-valid", () => {
    const route = routeSrc();
    const jobs = ["macro-indicators", "macro-aux", "macro-valid"];
    let pos = -1;
    for (const j of jobs) {
      const i = route.indexOf(j);
      expect(i, `缺管线 job：${j}`).toBeGreaterThan(pos);
      pos = i;
    }
    expect(route, "三管线声明不完整").toContain('["macro-indicators", "macro-aux", "macro-valid"]');
  });

  it("手动触发标记：--trigger manual（与定时任务同链路，非第二调度源）", () => {
    const route = routeSrc();
    expect(route).toContain('"--trigger"');
    expect(route).toContain('"manual"');
    // run-id 可回查任务链
    expect(route).toContain('"--run-id"');
    expect(route).toMatch(/manual-/);
  });

  it("超时设置存在：单 job timeout + 总超时预算（5 分钟）+ maxDuration", () => {
    const route = routeSrc();
    expect(route, "execFile 未设 timeout").toMatch(/timeout:\s*timeoutMs/);
    expect(route, "缺总超时预算").toContain("TOTAL_TIMEOUT_MS");
    expect(route).toMatch(/TOTAL_TIMEOUT_MS\s*=\s*5\s*\*\s*60\s*\*\s*1000/);
    expect(route, "缺 maxDuration").toMatch(/maxDuration\s*=\s*300/);
    // 超时预算耗尽 → 剩余 job 不执行
    expect(route).toContain("总超时预算");
  });
});

// ─────────────────────────────────────────────────────────────
// R-AD-18 主指标不重复：trade 卡细项无「出口同比」
// ─────────────────────────────────────────────────────────────
describe("macro.ts trade 卡主指标不重复（R-AD-18）", () => {
  it("trade 主指标 = 出口同比（走势本身）；细项区只列进口同比，不重复列主指标行", () => {
    const svc = svcSrc();
    expect(svc, "trade 主指标缺失").toContain('main: "出口同比"');
    expect(svc, "细项区重复列出主指标「出口同比」").not.toContain('name: "出口同比"');
    expect(svc, "trade 细项缺进口同比").toContain('name: "进口同比"');
    // VALID_CODES 注释口径：进出口 2 码（TRADE_EXP / TRADE_IMP）仍在查询白名单
    expect(svc).toContain("'TRADE_EXP_YOY'");
    expect(svc).toContain("'TRADE_IMP_YOY'");
  });
});
