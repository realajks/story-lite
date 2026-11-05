import { NextRequest, NextResponse } from "next/server";
import { getChapter, updateChapter, deleteChapter } from "@/lib/services/outline";
import { promoteChapterNotesToStory } from "@/lib/services/notes";
import { shelveForeshadowsOfChapter } from "@/lib/services/foreshadow";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  const ch = getChapter(id);
  if (!ch) return NextResponse.json({ error: "章节不存在" }, { status: 404 });
  return NextResponse.json({ chapter: ch });
}

export async function PATCH(req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  const ch = updateChapter(id, await req.json());
  if (!ch) return NextResponse.json({ error: "章节不存在" }, { status: 404 });
  return NextResponse.json({ chapter: ch });
}

export async function DELETE(_req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  const storyId = deleteChapter(id);
  if (!storyId) return NextResponse.json({ error: "章节不存在" }, { status: 404 });
  const notesMoved = promoteChapterNotesToStory(storyId, id);
  const foreshadowsShelved = shelveForeshadowsOfChapter(storyId, id);
  return NextResponse.json({ ok: true, storyId, notesMoved, foreshadowsShelved });
}
