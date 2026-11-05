import { NextRequest, NextResponse } from "next/server";
import { listForeshadows, isOpen } from "@/lib/services/foreshadow";
import { getChapter } from "@/lib/services/outline";

type Ctx = { params: Promise<{ chapterId: string }> };

export async function GET(_req: NextRequest, { params }: Ctx) {
  const { chapterId } = await params;
  const ch = getChapter(chapterId);
  if (!ch) return NextResponse.json({ error: "章节不存在" }, { status: 404 });
  const all = listForeshadows(ch.story_id);
  // 埋设于本章的伏笔
  const seededHere = all.filter((e) => e.chapter_id === chapterId).map((e) => ({ ...e, closed: !isOpen(e) && e.replies.length > 0 }));
  return NextResponse.json({ foreshadows: seededHere });
}
