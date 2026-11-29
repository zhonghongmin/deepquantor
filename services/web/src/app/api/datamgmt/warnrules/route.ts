import { NextResponse } from "next/server";
import { createRule, deleteRule, getWarnRules, updateRule } from "@/services/warnrule";

export const dynamic = "force-dynamic";

/** AD-02 预警规则配置 API（R-AD-17）：GET 列表 / POST 新增 / PUT 编辑（含启停）/ DELETE 删除。
 *  零写回（D-25）：仅操作 signal.macro_warn_rule。 */
export async function GET() {
  try {
    const data = await getWarnRules();
    return NextResponse.json({ code: 0, message: "ok", data });
  } catch (e) {
    return NextResponse.json({
      code: 1,
      message: e instanceof Error ? e.message : String(e),
      data: null,
    });
  }
}

export async function POST(req: Request) {
  try {
    const body = await req.json();
    const r = await createRule(body);
    return NextResponse.json({ code: r.ok ? 0 : 1, message: r.message, data: r.ruleCode ?? null });
  } catch (e) {
    return NextResponse.json({
      code: 1,
      message: e instanceof Error ? e.message : String(e),
      data: null,
    });
  }
}

export async function PUT(req: Request) {
  try {
    const body = await req.json();
    const r = await updateRule(body);
    return NextResponse.json({ code: r.ok ? 0 : 1, message: r.message, data: null });
  } catch (e) {
    return NextResponse.json({
      code: 1,
      message: e instanceof Error ? e.message : String(e),
      data: null,
    });
  }
}

export async function DELETE(req: Request) {
  try {
    const body = await req.json();
    const r = await deleteRule(String(body?.rule_code ?? ""));
    return NextResponse.json({ code: r.ok ? 0 : 1, message: r.message, data: null });
  } catch (e) {
    return NextResponse.json({
      code: 1,
      message: e instanceof Error ? e.message : String(e),
      data: null,
    });
  }
}
