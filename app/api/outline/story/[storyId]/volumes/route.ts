import { NextRequest, NextResponse } from "next/server";
import { getVolumes, addManualVolume, outlineTree } from "@/lib/services/outline";

type Ctx = { params: Promise<{ storyId: string }> };

export async function GET(_req: NextRequest, { params }: Ctx) {
  const { storyId } = await params;
  return NextResponse.json({ volumes: getVolumes(storyId) });
}

export async function POST(req: NextRequest, { params }: Ctx) {
  const { storyId } = await params;
  try {
    const body = await req.json().catch(() => ({})) as { title?: string };
    const vol = addManualVolume(storyId, body);
    if (!vol) return NextResponse.json({ error: "故事不存在或架构不允许" }, { status: 400 });
    return NextResponse.json({ volume: vol, tree: outlineTree(storyId) });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
}
