import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { listNotes, listArchivedNotes, createNote } from "@/lib/services/notes";
import { getStory } from "@/lib/services/story";

type Ctx = { params: Promise<{ storyId: string }> };

export async function GET(req: NextRequest, { params }: Ctx) {
  const { storyId } = await params;
  const story = getStory(storyId);
  if (!story) return NextResponse.json({ error: "项目不存在" }, { status: 404 });
  const url = new URL(req.url);
  const archived = url.searchParams.get("archived") === "1";
  return NextResponse.json({ notes: archived ? listArchivedNotes(storyId) : listNotes(storyId) });
}

export async function POST(req: NextRequest, { params }: Ctx) {
  const { storyId } = await params;
  const story = getStory(storyId);
  if (!story) return NextResponse.json({ error: "项目不存在" }, { status: 404 });
  const body = z.object({
    content: z.string().default(""),
    title: z.string().optional(),
    scope: z.enum(["story", "volume", "chapter"]).optional(),
    targetId: z.string().nullable().optional()
  }).parse(await req.json());
  const note = createNote(storyId, body.content, { title: body.title ?? "", scope: body.scope, targetId: body.targetId });
  return NextResponse.json({ note }, { status: 201 });
}
