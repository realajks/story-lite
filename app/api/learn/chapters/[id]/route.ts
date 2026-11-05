import { NextRequest, NextResponse } from "next/server";
import { buildDiff } from "@/lib/review/learner";
import { getChapter } from "@/lib/services/outline";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  if (!getChapter(id)) return NextResponse.json({ error: "章节不存在" }, { status: 404 });
  const info = buildDiff(id);
  return NextResponse.json(info);
}
