import { NextRequest, NextResponse } from "next/server";
import { chapterDetail, detailGeneratedAt } from "@/lib/services/detail";
import { getChapter } from "@/lib/services/outline";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  const ch = getChapter(id);
  if (!ch) return NextResponse.json({ error: "章节不存在" }, { status: 404 });
  return NextResponse.json({ ...chapterDetail(id), detail_generated_at: detailGeneratedAt(id) });
}
