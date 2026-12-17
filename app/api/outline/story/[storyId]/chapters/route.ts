import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { addManualChapter, outlineTree } from "@/lib/services/outline";
import { getStory } from "@/lib/services/story";

type Ctx = { params: Promise<{ storyId: string }> };

export async function POST(req: NextRequest, { params }: Ctx) {
  const { storyId } = await params;
  const body = z.object({
    volumeId: z.string().optional(),
    title: z.string(),
    attributes: z.array(z.string()).optional(),
    summary: z.string().optional(),
    word_target: z.number().optional(),
    reader_emotion: z.string().optional(),
    emotion_level: z.number().min(1).max(10).optional(),
    emotion_arc: z.string().optional(),
    beat_role: z.string().optional(),
    intensity: z.number().min(1).max(5).optional(),
    value_from: z.string().optional(),
    value_to: z.string().optional(),
    turn: z.string().optional(),
    cost: z.string().optional(),
    conflict_form: z.string().optional(),
    hook: z.string().optional(),
    before_chapter_no: z.number().int().positive().optional() // 插到该卷内第 N 章（视图章号）前；缺省=卷末
  }).parse(await req.json());
  if (!getStory(storyId)) return NextResponse.json({ error: "故事不存在" }, { status: 404 });
  try {
    const chapter = await addManualChapter(storyId, body);
    if (!chapter) return NextResponse.json({ error: "创建失败" }, { status: 400 });
    return NextResponse.json({ chapter, tree: outlineTree(storyId) }, { status: 201 });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
}
