import { NextResponse } from "next/server";
import { listJobs } from "@/lib/services/jobs";

export async function GET() {
  return NextResponse.json({ jobs: listJobs(), now: Date.now() });
}
