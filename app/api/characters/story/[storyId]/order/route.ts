import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getStory } from "@/lib/services/story";
import { reorderCharacters } from "@/lib/services/characters";

type Ctx = { params: Promise<{ storyId: string }> };

/** 拖拽排序：传整组角色 id 的新顺序，服务端按序重排落库 */
export async function POST(req: NextRequest, { params }: Ctx) {
  const { storyId } = await params;
  if (!getStory(storyId)) return NextResponse.json({ error: "故事不存在" }, { status: 404 });
  try {
    const body = z.object({ order: z.array(z.string()).max(500) }).parse(await req.json());
    const list = reorderCharacters(storyId, body.order);
    return NextResponse.json({ ok: true, characters: list });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
}
