import { NextResponse } from "next/server";
import { listJobs } from "@/lib/services/jobs";

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const job = listJobs().find((j) => j.id === id);
  if (!job) return NextResponse.json({ error: "任务不存在或已结束" }, { status: 404 });
  return NextResponse.json({ job, now: Date.now() });
}
