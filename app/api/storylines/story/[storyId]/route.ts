import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getStory } from "@/lib/services/story";
import { listStorylines, addStoryline, type StorylineInput } from "@/lib/services/storylines";

type Ctx = { params: Promise<{ storyId: string }> };

const inputSchema = z.object({
  name: z.string().optional(),
  kind: z.enum(["主线", "支线"]).optional(),
  desc: z.string().optional(),
  characters: z.array(z.string()).optional(),
  goal: z.string().optional(),
  state: z.enum(["进行中", "已收束", "搁置"]).optional(),
  vol_from: z.number().int().positive().optional(),        // 活跃起始卷（贯穿=1）
  vol_to: z.number().int().positive().nullable().optional() // 活跃结束卷；null=延伸到最后一卷
});

/** 故事线定义：GET 列表 / POST 新增 */
export async function GET(_req: NextRequest, { params }: Ctx) {
  const { storyId } = await params;
  if (!getStory(storyId)) return NextResponse.json({ error: "故事不存在" }, { status: 404 });
  return NextResponse.json({ storylines: listStorylines(storyId) });
}

export async function POST(req: NextRequest, { params }: Ctx) {
  const { storyId } = await params;
  if (!getStory(storyId)) return NextResponse.json({ error: "故事不存在" }, { status: 404 });
  const body = inputSchema.parse(await req.json());
  const storyline = addStoryline(storyId, body as StorylineInput);
  return NextResponse.json({ storyline });
}
