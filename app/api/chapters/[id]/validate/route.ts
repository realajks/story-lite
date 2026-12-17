import { NextRequest, NextResponse } from "next/server";
import { getChapter } from "@/lib/services/outline";
import { runChapterValidation } from "@/lib/services/chapterCheck";
import { findConflict } from "@/lib/services/jobs";

type Ctx = { params: Promise<{ id: string }> };

/** 手动体量体检（纯规则，不调模型）；结果写入 chapter.json.validation */
export async function POST(_req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  const ch = getChapter(id);
  if (!ch) return NextResponse.json({ error: "章节不存在" }, { status: 404 });
  const conflict = findConflict({ kind: "writer", storyId: ch.story_id, chapterId: id });
  if (conflict) {
    return NextResponse.json({ error: "本章有 AI 任务正在进行中，请等它结束后再体检" }, { status: 409 });
  }
  try {
    const validation = runChapterValidation(id, { source: "manual" });
    return NextResponse.json({ validation });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
}
