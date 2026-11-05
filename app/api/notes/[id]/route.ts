import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getNote, updateNote, deleteNote } from "@/lib/services/notes";
import { listStories } from "@/lib/services/story";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  for (const story of listStories()) {
    const n = getNote(story.id, id);
    if (n) return NextResponse.json({ note: n });
  }
  return NextResponse.json({ error: "便签不存在" }, { status: 404 });
}

export async function PATCH(req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  const body = z.object({
    content: z.string().optional(),
    title: z.string().optional(),
    scope: z.enum(["story", "volume", "chapter"]).optional(),
    targetId: z.string().nullable().optional(),
    archived: z.boolean().optional()
  }).parse(await req.json());
  for (const story of listStories()) {
    const n = updateNote(story.id, id, { ...body, targetId: body.targetId === undefined ? undefined : body.targetId });
    if (n) return NextResponse.json({ note: n });
  }
  return NextResponse.json({ error: "便签不存在" }, { status: 404 });
}

export async function DELETE(_req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  for (const story of listStories()) {
    if (deleteNote(story.id, id)) return NextResponse.json({ ok: true });
  }
  return NextResponse.json({ error: "便签不存在" }, { status: 404 });
}
