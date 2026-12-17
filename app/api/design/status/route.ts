import { NextRequest, NextResponse } from "next/server";
import { readImportReport } from "@/lib/services/designImport";
import { listJobs } from "@/lib/services/jobs";

export async function GET(req: NextRequest) {
  const storyId = req.nextUrl.searchParams.get("storyId") ?? "";
  if (!storyId) return NextResponse.json({ error: "缺少 storyId" }, { status: 400 });
  const report = readImportReport(storyId);
  const job = listJobs().find((j) => j.kind === "design_import" && j.storyId === storyId) ?? null;
  return NextResponse.json({ report, job });
}
