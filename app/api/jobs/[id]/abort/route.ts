import { NextResponse } from "next/server";
import { abortJob } from "@/lib/services/jobs";

/** 中断一个正在运行的任务（AI 请求立刻取消） */
export async function POST(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const r = abortJob(id);
  if (!r.found) {
    return NextResponse.json({ error: "任务不存在或已结束" }, { status: 404 });
  }
  return NextResponse.json({ ok: true, job: r.job });
}
