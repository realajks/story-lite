import { NextResponse } from "next/server";
import { getWorkRun } from "@/lib/services/workRuns";
import { abortJob } from "@/lib/services/jobs";

type Ctx = { params: Promise<{ id: string }> };

export async function POST(_req: Request, { params }: Ctx) {
  const { id } = await params;
  const run = getWorkRun(id);
  if (!run) return NextResponse.json({ error: "工作记录不存在或已清理" }, { status: 404 });
  if (run.status !== "running") return NextResponse.json({ error: "这项工作已经结束" }, { status: 409 });
  if (!run.jobId) return NextResponse.json({ error: "这项工作没有可中断的后台任务" }, { status: 409 });
  const r = abortJob(run.jobId);
  if (!r.found) return NextResponse.json({ error: "后台任务已结束" }, { status: 404 });
  return NextResponse.json({ ok: true, job: r.job });
}
