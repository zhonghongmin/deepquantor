/**
 * AD-02 定时任务「立即执行 / 执行历史」符合性测试（Verifier 终验轮 3 · 独立验证）
 *
 * 断言来源（设计基线，非实现自证）：
 *  - 需求文档 §5.9.3 P3（#datamgmt 定时任务 Tab）：操作列「立即执行」；
 *    「执行历史」按任务筛选实例列表，字段 = 触发方式（自动/手动/补跑）、起止时间、
 *    耗时、退出码、状态、重试次数、操作人（+ 日志摘要）；
 *  - AD-02 验收面：调度唯一执行源 = workbuddy / dq.cli；本 route 只触发、零写库，
 *    job_instance 由 CLI 内 PostgresStatusSink 自写；
 *  - 注入防线：job_key 格式白名单 ^[a-z0-9][a-z0-9-]{0,63}$ + task.job_def 查库双重校验，
 *    execFile 数组参数（非 shell 拼接）。
 *
 * 边界：仅本文件；不改业务代码、不改其他测试。
 * 有效性闸门：设 DQ_JOBS_FIXTURE_DIR 指向 stub 源码根（只放被破坏的 route 文件，
 * 未放文件回退真实源码），坏实现必须 FAIL；真实实现（不设该变量）必须 PASS。
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(__dirname, ".."); // services/web
const FIXTURE = process.env.DQ_JOBS_FIXTURE_DIR;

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

const pageSrc = (): string => stripComments(source("src/app/admin/datamgmt/page.tsx"));
const runSrc = (): string => stripComments(source("src/app/api/datamgmt/jobs/run/route.ts"));
const histSrc = (): string => stripComments(source("src/app/api/datamgmt/jobs/history/route.ts"));
const svcSrc = (): string => stripComments(source("src/services/datamgmt.ts"));

/** 写库 SQL 形态（run route 与 history 只读链路必须为零命中）。 */
const WRITE_SQL = /(INSERT\s+INTO|UPDATE\s+\w|DELETE\s+FROM|TRUNCATE\s+\w)/i;

/** services/datamgmt.ts 单函数切片（注释已剥离，函数间以下一个 export async function 分界）。 */
const svcFn = (name: string): string => {
  const s = svcSrc();
  const i = s.indexOf(`export async function ${name}`);
  expect(i, `服务函数缺失：${name}`).toBeGreaterThanOrEqual(0);
  const j = s.indexOf("export async function", i + 10);
  return s.slice(i, j > 0 ? j : undefined);
};

// ─────────────────────────────────────────────────────────────
// 页面「立即执行」：按钮存在 + 确认流程 + 双 loading + toast（AD-02 · P3）
// ─────────────────────────────────────────────────────────────
describe("页面「立即执行」（AD-02 · P3 操作列）", () => {
  it("J-1 每行有「立即执行」按钮，点击进入确认态而非直接执行", () => {
    const s = pageSrc();
    expect(s, "行内按钮缺 setConfirmRun 入口").toContain('onClick={() => setConfirmRun(j)}');
    expect(s, "按钮文案缺「立即执行」").toContain('"立即执行"');
    // 直接执行反例：行按钮不得直接调 doRun（必须先过确认弹窗）
    expect(s, "行按钮直接执行（未走确认）").not.toContain('onClick={() => doRun(j)}');
  });

  it("J-2 确认弹窗：显示任务名 + 确认执行/取消 + 确认后才 POST", () => {
    const s = pageSrc();
    expect(s, "确认弹窗缺失").toContain("confirmRun && (");
    expect(s, "弹窗未显示任务名").toContain("立即执行 · {confirmRun.jobName}");
    expect(s, "弹窗未显示 jobKey").toContain("{confirmRun.jobKey}");
    expect(s, "缺「确认执行」按钮").toContain('"确认执行"');
    expect(s, "缺「取消」按钮").toContain("取消</button>");
    expect(s, "确认按钮未绑定 doRun").toContain("onClick={() => doRun(confirmRun)}");
  });

  it("J-3 双 loading：行按钮与确认按钮均按 runningKey 置灰并切换「执行中…」", () => {
    const s = pageSrc();
    expect((s.match(/disabled=\{runningKey === /g) ?? []).length,
      "行按钮 + 确认按钮共 2 处 runningKey 置灰").toBe(2);
    expect((s.match(/"执行中…"/g) ?? []).length,
      "两处 loading 文案（行内 + 弹窗）").toBe(2);
  });

  it("J-4 doRun 走 POST /api/datamgmt/jobs/run（带 jobKey），完成后 toast 回报并刷新列表", () => {
    const s = pageSrc();
    expect(s, "doRun 未调用 run route").toContain('"/api/datamgmt/jobs/run"');
    expect(s, "POST 体缺 jobKey").toContain("{ jobKey: j.jobKey }");
    expect(s, "缺 toast 回报").toContain("setToast(r.message)");
    expect(s, "完成后未刷新列表").toContain("setConfirmRun(null)");
  });
});

// ─────────────────────────────────────────────────────────────
// 页面「执行历史」弹窗：8 字段类目（AD-02 · P3 执行历史）
// ─────────────────────────────────────────────────────────────
describe("页面「执行历史」弹窗（AD-02 · P3 8 字段类目）", () => {
  const histModal = (): string => {
    const s = pageSrc();
    const i = s.indexOf("{hist && (");
    expect(i, "执行历史弹窗缺失").toBeGreaterThanOrEqual(0);
    return s.slice(i);
  };

  it("H-1 弹窗表头含 8 类目（触发方式/起止(两列)/耗时/退出码/状态/重试/操作人/日志摘要）", () => {
    const m = histModal();
    for (const th of [
      "<th>触发方式</th>", "<th>开始时间</th>", "<th>结束时间</th>", "<th>耗时</th>",
      "<th>退出码</th>", "<th>状态</th>", "<th>重试</th>", "<th>操作人</th>", "<th>日志摘要</th>",
    ]) {
      expect(m, `执行历史表头缺：${th}`).toContain(th);
    }
  });

  it("H-2 弹窗四态齐备：加载/错误/空态/数据行，且有标题行关闭按钮", () => {
    const m = histModal();
    const s = pageSrc();
    expect(m, "缺加载态").toContain("加载中");
    expect(m, "缺错误态").toContain("执行历史加载失败");
    expect(m, "缺空态").toContain("暂无执行记录");
    expect(m, "缺关闭按钮").toContain('aria-label="关闭"');
    // 触发方式文案：P3 规格 自动 / 手动 / 补跑（TRIGGER_TXT 在页面顶部定义）
    expect(s, "触发方式映射缺失").toContain('auto: "自动", manual: "手动", rerun: "补跑"');
  });

  it("H-3 打开历史即按任务请求 GET /api/datamgmt/jobs/history?job_key=…", () => {
    const s = pageSrc();
    expect(s, "未请求 history route")
      .toContain("`/api/datamgmt/jobs/history?job_key=${encodeURIComponent(j.jobKey)}`");
    expect(s, "jobKey 未做 encodeURIComponent").toContain("encodeURIComponent(j.jobKey)");
  });
});

// ─────────────────────────────────────────────────────────────
// run route 源码断言：execFile 数组参数 / 双重白名单 / 零写库 / 5 分钟超时
// ─────────────────────────────────────────────────────────────
describe("run route 源码断言（POST /api/datamgmt/jobs/run）", () => {
  it("R-1 execFile 数组参数：dq.cli 子命令逐项传参，禁 shell 拼接", () => {
    const s = runSrc();
    expect(s, "未用 execFile（promisify）").toContain("promisify(execFile)");
    expect(s, "未以数组参数调用 execFileAsync(py, args)").toContain("execFileAsync(py, args");
    expect(s, "args 数组缺 -m dq.cli <jobKey> 逐项传参").toContain('"-m", "dq.cli", jobKey');
    // 反例：不得出现 exec()/execSync/shell:true 等拼接面
    expect(s, "出现 shell 拼接面：exec(/execSync").not.toMatch(/exec\(|execSync/);
    expect(s, "出现 shell: true").not.toMatch(/shell:\s*true/);
    expect(s, "出现模板串拼命令").not.toMatch(/`-m\s+dq\.cli/);
  });

  it("R-2 job_key 双重校验：格式白名单正则 + task.job_def 查库（isRegisteredJob）", () => {
    const s = runSrc();
    expect(s, "格式白名单正则缺失").toContain('const JOB_KEY_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;');
    expect(s, "白名单未被执行").toContain("JOB_KEY_RE.test(jobKey)");
    expect(s, "查库校验缺失（isRegisteredJob）").toContain("await isRegisteredJob(jobKey)");
    // 校验顺序：两个校验必须在 execFile 之前
    const gate = Math.max(
      s.indexOf("JOB_KEY_RE.test(jobKey)"),
      s.indexOf("await isRegisteredJob(jobKey)"),
    );
    expect(gate, "校验晚于 execFile").toBeLessThan(s.indexOf("execFileAsync(py, args"));
    // 服务层查库 SQL：task.job_def 参数化查询（$1 占位，非字符串拼接）
    const fn = svcFn("isRegisteredJob");
    expect(fn, "未查 task.job_def").toContain("FROM task.job_def WHERE job_key = $1");
    expect(fn, "SQL 出现 jobKey 字符串拼接").not.toMatch(/\$\{jobKey\}|'\s*\+\s*jobKey/);
  });

  it("R-3 零写库：run route 与 isRegisteredJob/getJobHistory 均无写 SQL", () => {
    expect(runSrc(), "run route 出现写库 SQL").not.toMatch(WRITE_SQL);
    expect(svcFn("isRegisteredJob"), "isRegisteredJob 出现写 SQL").not.toMatch(WRITE_SQL);
    expect(svcFn("getJobHistory"), "getJobHistory 出现写 SQL").not.toMatch(WRITE_SQL);
    // job_instance 由 CLI 自写：route 内不得触碰 job_instance 表
    expect(runSrc(), "run route 直接触碰 job_instance").not.toContain("job_instance");
  });

  it("R-4 超时与执行预算：5 分钟超时传入 execFile 选项", () => {
    const s = runSrc();
    expect(s, "缺 5 分钟超时常量").toContain("const TIMEOUT_MS = 5 * 60 * 1000;");
    expect(s, "timeout 未传入 execFile 选项").toContain("timeout: TIMEOUT_MS");
    expect(s, "缺 maxDuration=300 执行预算").toContain("maxDuration = 300");
  });
});

// ─────────────────────────────────────────────────────────────
// history route 只读断言（GET /api/datamgmt/jobs/history）
// ─────────────────────────────────────────────────────────────
describe("history route 只读断言（GET /api/datamgmt/jobs/history）", () => {
  it("S-1 只读：白名单入参 + getJobHistory(20) + 全链路无写 SQL", () => {
    const s = histSrc();
    expect(s, "job_key 白名单缺失").toContain('const JOB_KEY_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;');
    expect(s, "白名单未被执行").toContain("JOB_KEY_RE.test(jobKey)");
    expect(s, "未走 getJobHistory(最近 20 条)").toContain("getJobHistory(jobKey, 20)");
    expect(s, "history route 出现写库 SQL").not.toMatch(WRITE_SQL);
    // 服务层 SQL：参数化只读查询
    const fn = svcFn("getJobHistory");
    expect(fn, "未查 task.job_instance").toContain("FROM task.job_instance");
    expect(fn, "非参数化 WHERE").toContain("WHERE job_key = $1");
    expect(fn, "未按 started_at 倒序").toContain("ORDER BY started_at DESC");
    expect(fn, "未做 LIMIT 限流").toContain("LIMIT $2");
    expect(fn, "getJobHistory 出现写 SQL").not.toMatch(WRITE_SQL);
    expect(fn, "SQL 出现 jobKey 字符串拼接").not.toMatch(/\$\{jobKey\}|'\s*\+\s*jobKey/);
  });
});
