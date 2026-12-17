import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { readAnalysis, runAnalysis, resetAnalysis } from "@/lib/services/materialAnalysis";
import { getStory } from "@/lib/services/story";
import { isWorkflowEnabled } from "@/lib/services/settings";

type Ctx = { params: Promise<{ storyId: string }> };

export async function GET(_req: NextRequest, { params }: Ctx) {
  const { storyId } = await params;
  if (!getStory(storyId)) return NextResponse.json({ error: "故事不存在" }, { status: 404 });
  return NextResponse.json({ analysis: readAnalysis(storyId) });
}

export async function POST(req: NextRequest, { params }: Ctx) {
  const { storyId } = await params;
  if (!getStory(storyId)) return NextResponse.json({ error: "故事不存在" }, { status: 404 });
  if (!isWorkflowEnabled("material")) {
    return NextResponse.json({ error: "工作流「资料分析」未启用（AI 设置 → 工作流编辑器开启）" }, { status: 400 });
  }
  const body = z.object({ mode: z.enum(["quick", "faithful"]).optional().default("faithful") }).parse(await req.json());
  try {
    const analysis = await runAnalysis(storyId, body.mode);
    return NextResponse.json({ analysis });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}

export async function DELETE(_req: NextRequest, { params }: Ctx) {
  const { storyId } = await params;
  resetAnalysis(storyId);
  return NextResponse.json({ ok: true });
}
