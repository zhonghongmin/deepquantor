import { NextResponse } from "next/server";
import { getMicroObservations } from "@/services/micro";

export const dynamic = "force-dynamic";

/** GET /api/micro/observations?window_start=YYYY-MM-DD（缺省近 1 自然年）。
 *  MI-07 只读供给：四类观测序列 + 分量 + data_as_of + degraded_dims，缺数 null 不补零。 */
export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const windowStart = url.searchParams.get("window_start") ?? undefined;
    const data = await getMicroObservations(windowStart);
    return NextResponse.json({ code: 0, message: "ok", data });
  } catch (e) {
    return NextResponse.json({
      code: 1,
      message: e instanceof Error ? e.message : String(e),
      data: null,
    });
  }
}
