import { NextRequest, NextResponse } from "next/server";
import { listWorkRuns } from "@/lib/services/workRuns";

export async function GET(req: NextRequest) {
  try {
    const limitRaw = Number(new URL(req.url).searchParams.get("limit") || 50);
    const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(100, Math.round(limitRaw))) : 50;
    return NextResponse.json({ runs: listWorkRuns(limit) });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message || "读取工作记录失败" }, { status: 500 });
  }
}
