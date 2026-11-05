import { NextRequest, NextResponse } from "next/server";
import { listForeshadows, isOpen, purgeShelved } from "@/lib/services/foreshadow";
import { getStory } from "@/lib/services/story";

type Ctx = { params: Promise<{ storyId: string }> };

export async function GET(_req: NextRequest, { params }: Ctx) {
  const { storyId } = await params;
  const story = getStory(storyId);
  if (!story) return NextResponse.json({ error: "故事不存在" }, { status: 404 });
  const all = listForeshadows(storyId);
  const open = all.filter((e) => isOpen(e)).length;
  return NextResponse.json({
    foreshadows: all.map((e) => ({ ...e, closed: !isOpen(e) && e.replies.length > 0 })),
    openCount: open,
    total: all.length
  });
}

/** 批量永久清理该故事全部「搁置」伏笔 */
export async function DELETE(_req: NextRequest, { params }: Ctx) {
  const { storyId } = await params;
  const story = getStory(storyId);
  if (!story) return NextResponse.json({ error: "故事不存在" }, { status: 404 });
  const count = purgeShelved(storyId);
  return NextResponse.json({ ok: true, purged: count });
}
