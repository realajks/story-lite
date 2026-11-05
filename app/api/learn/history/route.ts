import { NextResponse } from "next/server";
import { listLearnings } from "@/lib/review/learner";

export async function GET() {
  return NextResponse.json({ learnings: listLearnings() });
}
