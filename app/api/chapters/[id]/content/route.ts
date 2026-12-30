import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { CHAPTER_LOCKED_MESSAGE, getChapterContent, saveChapterContent } from "@/lib/services/content";
import { getChapter } from "@/lib/services/outline";
import { clearAllPendingAI } from "@/lib/services/pendingAI";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  const ch = getChapter(id);
  if (!ch) return NextResponse.json({ error: "章节不存在" }, { status: 404 });
  const data = getChapterContent(id) ?? { content: "", updated_at: 0, word_count: 0 };
  void ch;
  return NextResponse.json(data);
}

export async function PUT(req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  const chapter = getChapter(id);
  if (!chapter) return NextResponse.json({ error: "章节不存在" }, { status: 404 });
  if (chapter.locked) return NextResponse.json({ error: CHAPTER_LOCKED_MESSAGE }, { status: 409 });
  try {
    const body = z.object({ content: z.string() }).parse(await req.json());
    const before = getChapterContent(id)?.updated_at ?? 0;
    const saved = saveChapterContent(id, body.content);
    if (!saved) return NextResponse.json({ error: "保存失败" }, { status: 500 });
    if (saved.updated_at !== before) clearAllPendingAI(id);
    return NextResponse.json(saved);
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
}
