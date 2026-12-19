import { NextResponse } from "next/server";
import { getWorkRun } from "@/lib/services/workRuns";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: Request, { params }: Ctx) {
  const { id } = await params;
  try {
    const run = getWorkRun(id);
    if (!run) return NextResponse.json({ error: "工作记录不存在或已清理" }, { status: 404 });
    return NextResponse.json({ run });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message || "读取工作记录失败" }, { status: 500 });
  }
}
