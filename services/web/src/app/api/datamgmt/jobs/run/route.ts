import { NextResponse } from "next/server";
import { execFile } from "child_process";
import { existsSync } from "fs";
import { promisify } from "util";
import { isRegisteredJob } from "@/services/datamgmt";

const execFileAsync = promisify(execFile);

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** AD-02 数据管理页「定时任务」Tab · 立即执行（P3 规格 §5.9.3：操作列 立即执行）。
 *
 *  职责边界（硬约束）：
 *  - 本 route 只负责按 job_key 用 child_process 触发 `python -m dq.cli`（与轮 2
 *    api/macro/update 同一实现方式：execFile 数组参数、PYTHONUTF8、绝对路径 python）；
 *  - job_instance 由 CLI 内 PostgresStatusSink 自写（状态/退出码/耗时/日志摘要），
 *    本 route 零写库；
 *  - job_key 双重白名单防注入：① 格式 ^[a-z0-9][a-z0-9-]{0,63}$；② 必须已登记
 *    task.job_def（isRegisteredJob 查库校验，未登记一律拒绝）；
 *  - execFile（非 shell），参数以数组传递，无 shell 拼接面。
 */

/** 仓库根（CLI 运行 cwd）；可用环境变量覆盖。 */
const REPO_ROOT = process.env.DQ_REPO_ROOT ?? "D:/develop/deepquantor";
/** python 解释器：先实测本机绝对路径，回退 PATH 中的 python3（同 api/macro/update）。 */
const PYTHON_CANDIDATES = [
  "C:/Users/Administrator/.workbuddy/binaries/python/versions/3.13.12/python3.exe",
  "python3",
];
/** job_key 合法形态（小写字母数字与连字符），首道注入防线。 */
const JOB_KEY_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
/** 单任务执行超时 5 分钟（macro-valid 实测约 1–2 分钟，参照 macro/update 总预算口径）。 */
const TIMEOUT_MS = 5 * 60 * 1000;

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

export async function POST(req: Request) {
  let body: { jobKey?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ code: 1, message: "请求体须为 JSON：{ jobKey }", data: null });
  }
  const jobKey = typeof body.jobKey === "string" ? body.jobKey.trim() : "";
  if (!JOB_KEY_RE.test(jobKey)) {
    return NextResponse.json({
      code: 1,
      message: `job_key 格式非法，拒绝执行：${jobKey.slice(0, 64)}`,
      data: null,
    });
  }
  if (!(await isRegisteredJob(jobKey))) {
    return NextResponse.json({
      code: 1,
      message: `job_key 未在 task.job_def 登记，拒绝执行：${jobKey}`,
      data: null,
    });
  }

  const py = resolvePython();
  const windowDate = localToday();
  const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
  const runId = `manual-${stamp}`;
  const args = [
    "-m", "dq.cli", jobKey,
    "--window-date", windowDate,
    "--run-id", runId,
    "--trigger", "manual",
    "--operator", "admin-web",
  ];
  try {
    const { stdout } = await execFileAsync(py, args, {
      cwd: REPO_ROOT,
      timeout: TIMEOUT_MS,
      maxBuffer: 10 * 1024 * 1024,
      windowsHide: true,
      // Windows 下 Python 子进程 stdout 默认 GBK，强制 UTF-8 保证 log_summary 不乱码
      env: { ...process.env, PYTHONIOENCODING: "utf-8", PYTHONUTF8: "1" },
    });
    const ls = stdout.split(/\r?\n/).filter((l) => l.trim());
    return NextResponse.json({
      code: 0,
      message: `任务 ${jobKey} 执行完成（run ${runId}）`,
      data: { jobKey, runId, windowDate, exitCode: 0, detail: ls.slice(-3).join(" / ").slice(0, 300) },
    });
  } catch (e) {
    const err = e as { stdout?: string; stderr?: string; message?: string; killed?: boolean; code?: unknown };
    const out = `${err.stdout ?? ""}\n${err.stderr ?? ""}`;
    const ls = out.split(/\r?\n/).filter((l) => l.trim());
    const exitCode = typeof err.code === "number" ? err.code : null;
    const detail = (err.killed
      ? `执行超时（> ${Math.round(TIMEOUT_MS / 1000)}s）`
      : err.message ?? "执行失败").slice(0, 300);
    return NextResponse.json({
      code: 1,
      message: `任务 ${jobKey} 执行失败（退出码 ${exitCode ?? "?"}），详情见执行历史`,
      data: { jobKey, runId, windowDate, exitCode, detail: ls.slice(-3).join(" / ").slice(0, 300) || detail },
    });
  }
}
