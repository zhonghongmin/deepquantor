import { NextResponse } from "next/server";
import { execFile } from "child_process";
import { existsSync } from "fs";
import { promisify } from "util";

const execFileAsync = promisify(execFile);

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** P10 页头「⟳ 更新数据」手动增量更新 API（需求 §5.9.3 P10 手动增量更新段）。
 *
 *  职责边界（硬约束）：
 *  - 本 route 只负责触发宏观采集三管线（macro-indicators / macro-aux / macro-valid）写库入口，
 *    禁止在此写任何行情 / 指标数据；
 *  - job_instance 由 CLI 内 PostgresStatusSink 自写，本 route 不入库任何额外字段；
 *  - 增量口径 R-AD-7 由 CLI 侧保证（逐项对比库内最新期次与预期发布时点，缺失期次拉取落库，
 *    未到发布时点的期次跳过且原值不变）；
 *  - 采集写库不属于 ① ② 只读展示副本隔离范围（D-19 只约束展示区）；
 *  - 更新任务与执行历史在数据管理页「定时任务」Tab 同链路可查（task.job_instance，
 *    与手动「立即执行」同一任务链，非新增第二调度源）。
 */

/** 仓库根（CLI 运行 cwd）；可用环境变量覆盖。 */
const REPO_ROOT = process.env.DQ_REPO_ROOT ?? "D:/develop/deepquantor";
/** python 解释器：先实测本机绝对路径，回退 PATH 中的 python3。 */
const PYTHON_CANDIDATES = [
  "C:/Users/Administrator/.workbuddy/binaries/python/versions/3.13.12/python3.exe",
  "python3",
];
/** 三管线执行顺序：先主指标、再辅助、最后验证层（macro-valid 实测约 1–2 分钟）。 */
const JOBS = ["macro-indicators", "macro-aux", "macro-valid"] as const;
/** 总超时上限 5 分钟（三管线合计）。 */
const TOTAL_TIMEOUT_MS = 5 * 60 * 1000;

export interface UpdateJobResult {
  job: string;
  lines: number;
  ok: boolean;
  detail: string;
}

function resolvePython(): string {
  for (const p of PYTHON_CANDIDATES) {
    if (p === "python3" || existsSync(p)) return p;
  }
  return "python3";
}

/** 本地时区今日 YYYY-MM-DD（窗口日期），避免 toISOString 的 UTC 偏移掉一天。 */
function localToday(): string {
  const d = new Date();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${m}-${day}`;
}

async function runJob(
  py: string, job: string, windowDate: string, runId: string, timeoutMs: number,
): Promise<UpdateJobResult> {
  const args = [
    "-m", "dq.cli", job,
    "--window-date", windowDate,
    "--run-id", runId,
    "--trigger", "manual",
    "--operator", "admin-web",
  ];
  try {
    const { stdout } = await execFileAsync(py, args, {
      cwd: REPO_ROOT,
      timeout: timeoutMs,
      maxBuffer: 10 * 1024 * 1024,
      windowsHide: true,
      // Windows 下 Python 子进程 stdout 默认跟随控制台代码页（GBK），强制 UTF-8 避免 log_summary 乱码
      env: { ...process.env, PYTHONIOENCODING: "utf-8", PYTHONUTF8: "1" },
    });
    const ls = stdout.split(/\r?\n/).filter((l) => l.trim());
    // detail 取 CLI log_summary 收尾几行（落库摘要），供前端提示与排查
    return { job, lines: ls.length, ok: true, detail: ls.slice(-3).join(" / ").slice(0, 300) };
  } catch (e) {
    const err = e as { stdout?: string; stderr?: string; message?: string; killed?: boolean };
    const out = `${err.stdout ?? ""}\n${err.stderr ?? ""}`;
    const ls = out.split(/\r?\n/).filter((l) => l.trim());
    const detail = (err.killed
      ? `执行超时（> ${Math.round(timeoutMs / 1000)}s）`
      : err.message ?? "执行失败").slice(0, 300);
    return { job, lines: ls.length, ok: false, detail };
  }
}

export async function POST() {
  const py = resolvePython();
  const windowDate = localToday();
  const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
  const runId = `manual-${stamp}`;
  const t0 = Date.now();
  const results: UpdateJobResult[] = [];
  for (const job of JOBS) {
    const remain = TOTAL_TIMEOUT_MS - (Date.now() - t0);
    if (remain <= 5000) {
      results.push({ job, lines: 0, ok: false, detail: "总超时预算（5 分钟）耗尽，未执行" });
      continue;
    }
    results.push(await runJob(py, job, windowDate, runId, remain));
  }
  const allOk = results.every((r) => r.ok);
  return NextResponse.json({
    code: allOk ? 0 : 1,
    message: allOk
      ? `三管线执行完成（run ${runId}）`
      : "部分管线失败，可重试增量更新",
    data: { results, runId, windowDate },
  });
}
