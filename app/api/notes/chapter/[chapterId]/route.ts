import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { listChapterNotes, createNote } from "@/lib/services/notes";
import { getChapter } from "@/lib/services/outline";

type Ctx = { params: Promise<{ chapterId: string }> };

export async function GET(_req: NextRequest, { params }: Ctx) {
  const { chapterId } = await params;
  const ch = getChapter(chapterId);
  if (!ch) return NextResponse.json({ error: "章节不存在" }, { status: 404 });
  return NextResponse.json({ notes: listChapterNotes(ch.story_id, chapterId) });
}

export async function POST(req: NextRequest, { params }: Ctx) {
  const { chapterId } = await params;
  const ch = getChapter(chapterId);
  if (!ch) return NextResponse.json({ error: "章节不存在" }, { status: 404 });
  const body = z.object({ content: z.string().default(""), title: z.string().optional() }).parse(await req.json());
  const note = createNote(ch.story_id, body.content, { title: body.title ?? "", scope: "chapter", targetId: chapterId });
  return NextResponse.json({ note }, { status: 201 });
}
