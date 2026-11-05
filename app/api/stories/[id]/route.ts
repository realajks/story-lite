import { NextRequest, NextResponse } from "next/server";
import { getStory, updateStory, deleteStory, storyReadyness, listQuestions } from "@/lib/services/story";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  const story = getStory(id);
  if (!story) return NextResponse.json({ error: "故事不存在" }, { status: 404 });
  // 注意：必须带 questions（前端 StoryInfoPanel 依赖 detail.questions）
  return NextResponse.json({ story, readiness: storyReadyness(story), questions: listQuestions(story.id) });
}

export async function PATCH(req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  try {
    const story = await updateStory(id, await req.json());
    if (!story) return NextResponse.json({ error: "故事不存在" }, { status: 404 });
    return NextResponse.json({ story, readiness: storyReadyness(story) });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}

export async function DELETE(_req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  await deleteStory(id);
  return NextResponse.json({ ok: true });
}
