import { NextRequest, NextResponse } from "next/server";
import { syncStoryStyles } from "@/lib/review/styles";
import { getStory } from "@/lib/services/story";

type Ctx = { params: Promise<{ id: string }> };

export async function POST(_req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  if (!getStory(id)) return NextResponse.json({ error: "故事不存在" }, { status: 404 });
  return NextResponse.json({ ok: true, story: syncStoryStyles(id) });
}
