import { NextRequest, NextResponse } from "next/server";
import { clearChapterForRewrite } from "@/lib/services/chapterRewrite";
import { getChapter } from "@/lib/services/outline";
import { CHAPTER_LOCKED_MESSAGE } from "@/lib/services/content";

type Ctx = { params: Promise<{ id: string }> };

/** 成章前清空正文：旧稿（含用户稿/AI 稿/分段）改名 .legacy-<ts> 留档，正文归空（重写语义） */
export async function POST(_req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  const chapter = getChapter(id);
  if (!chapter) return NextResponse.json({ error: "章节不存在" }, { status: 404 });
  if (chapter.locked) return NextResponse.json({ error: CHAPTER_LOCKED_MESSAGE }, { status: 409 });
  try {
    const r = clearChapterForRewrite(id);
    return NextResponse.json({ ok: true, cleared: r.cleared });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
