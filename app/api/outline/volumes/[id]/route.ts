import { NextRequest, NextResponse } from "next/server";
import { getVolume, updateVolume, deleteVolume } from "@/lib/services/outline";
import { promoteVolumeNotesToStory } from "@/lib/services/notes";
import { shelveForeshadowsOfChapter } from "@/lib/services/foreshadow";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  const vol = getVolume(id);
  if (!vol) return NextResponse.json({ error: "卷不存在" }, { status: 404 });
  return NextResponse.json({ volume: vol });
}

export async function PATCH(req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  const vol = updateVolume(id, await req.json());
  if (!vol) return NextResponse.json({ error: "卷不存在" }, { status: 404 });
  return NextResponse.json({ volume: vol });
}

export async function DELETE(_req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  const res = deleteVolume(id);
  if (!res) return NextResponse.json({ error: "卷不存在" }, { status: 404 });
  const notesMoved = promoteVolumeNotesToStory(res.storyId, id, res.chapterIds);
  let foreshadowsShelved = 0;
  for (const cid of res.chapterIds) {
    foreshadowsShelved += shelveForeshadowsOfChapter(res.storyId, cid);
  }
  return NextResponse.json({ ok: true, storyId: res.storyId, notesMoved, foreshadowsShelved });
}
