import { NextRequest, NextResponse } from "next/server";
import { getStory } from "@/lib/services/story";
import { listPendingForeshadows } from "@/lib/services/foreshadow";

type Ctx = { params: Promise<{ storyId: string }> };

/** 待确认的正文伏笔候选（GET；confirm/ignore 走单条端点） */
export async function GET(_req: NextRequest, { params }: Ctx) {
  const { storyId } = await params;
  if (!getStory(storyId)) return NextResponse.json({ error: "故事不存在" }, { status: 404 });
  return NextResponse.json({ candidates: listPendingForeshadows(storyId) });
}
