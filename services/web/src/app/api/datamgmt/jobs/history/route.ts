import { NextResponse } from "next/server";
import { getJobHistory } from "@/services/datamgmt";

export const dynamic = "force-dynamic";

/** AD-02 数据管理页「定时任务」Tab · 执行历史（P3 规格 §5.9.3：按任务筛选的实例列表）。
 *  GET ?job_key=xxx → task.job_instance 按 started_at 倒序最近 20 条；
 *  只读 SELECT，零写库。job_key 走格式白名单，防注入。 */
const JOB_KEY_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

export async function GET(req: Request) {
  const jobKey = (new URL(req.url).searchParams.get("job_key") ?? "").trim();
  if (!JOB_KEY_RE.test(jobKey)) {
    return NextResponse.json({
      code: 1,
      message: `job_key 格式非法：${jobKey.slice(0, 64)}`,
      data: null,
    });
  }
  try {
    const data = await getJobHistory(jobKey, 20);
    return NextResponse.json({ code: 0, message: "ok", data });
  } catch (e) {
    return NextResponse.json({
      code: 1,
      message: e instanceof Error ? e.message : String(e),
      data: null,
    });
  }
}
