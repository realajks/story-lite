import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { listVolumeNotes, createNote } from "@/lib/services/notes";
import { getVolume } from "@/lib/services/outline";

type Ctx = { params: Promise<{ volumeId: string }> };

export async function GET(_req: NextRequest, { params }: Ctx) {
  const { volumeId } = await params;
  const vol = getVolume(volumeId);
  if (!vol) return NextResponse.json({ error: "卷不存在" }, { status: 404 });
  return NextResponse.json({ notes: listVolumeNotes(vol.story_id, volumeId) });
}

export async function POST(req: NextRequest, { params }: Ctx) {
  const { volumeId } = await params;
  const vol = getVolume(volumeId);
  if (!vol) return NextResponse.json({ error: "卷不存在" }, { status: 404 });
  const body = z.object({ content: z.string().default(""), title: z.string().optional() }).parse(await req.json());
  const note = createNote(vol.story_id, body.content, { title: body.title ?? "", scope: "volume", targetId: volumeId });
  return NextResponse.json({ note }, { status: 201 });
}
