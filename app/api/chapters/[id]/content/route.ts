import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getChapterContent, saveChapterContent } from "@/lib/services/content";
import { getChapter } from "@/lib/services/outline";
import { validationStale } from "@/lib/services/chapterCheck";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  const ch = getChapter(id);
  if (!ch) return NextResponse.json({ error: "章节不存在" }, { status: 404 });
  const data = getChapterContent(id) ?? { content: "", updated_at: 0, word_count: 0 };
  const validation = ch.validation ?? null;
  return NextResponse.json({
    ...data,
    validation,
    validation_stale: validation ? validationStale(ch, data.updated_at) : false
  });
}

export async function PUT(req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  if (!getChapter(id)) return NextResponse.json({ error: "章节不存在" }, { status: 404 });
  try {
    const body = z.object({ content: z.string() }).parse(await req.json());
    const saved = saveChapterContent(id, body.content);
    if (!saved) return NextResponse.json({ error: "保存失败" }, { status: 500 });
    return NextResponse.json(saved);
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
}
