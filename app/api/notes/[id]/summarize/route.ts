import { NextRequest, NextResponse } from "next/server";
import { getNote, updateNote, summarizeNoteTitle } from "@/lib/services/notes";
import { listStories } from "@/lib/services/story";
import { resolveClientFor } from "@/lib/services/settings";

type Ctx = { params: Promise<{ id: string }> };

export async function POST(_req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  try {
    let target: { storyId: string; noteId: string; content: string } | null = null;
    for (const story of listStories()) {
      const n = getNote(story.id, id);
      if (n) { target = { storyId: story.id, noteId: n.id, content: n.content }; break; }
    }
    if (!target) return NextResponse.json({ error: "便签不存在" }, { status: 404 });
    const client = resolveClientFor("planner");
    const ready = client.ready();
    if (!ready.ok) return NextResponse.json({ error: ready.reason }, { status: 400 });
    const title = await summarizeNoteTitle(client, target.content);
    const note = updateNote(target.storyId, target.noteId, { title });
    return NextResponse.json({ note, title });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
