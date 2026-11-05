import { NextRequest, NextResponse } from "next/server";
import { landAnalysis } from "@/lib/services/materialLand";
import { getStory } from "@/lib/services/story";

type Ctx = { params: Promise<{ storyId: string }> };

export async function POST(_req: NextRequest, { params }: Ctx) {
  const { storyId } = await params;
  if (!getStory(storyId)) return NextResponse.json({ error: "故事不存在" }, { status: 404 });
  try {
    const result = await landAnalysis(storyId);
    return NextResponse.json({ ok: true, result });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
}
