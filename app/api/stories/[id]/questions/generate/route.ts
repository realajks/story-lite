import { NextRequest, NextResponse } from "next/server";
import { getStory, addQuestion } from "@/lib/services/story";
import { questionsPrompt } from "@/lib/prompts/questions";
import { resolveClientFor, isWorkflowEnabled, getFeatureMaxTokens } from "@/lib/services/settings";

type Ctx = { params: Promise<{ id: string }> };

export async function POST(_req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  try {
    const story = getStory(id);
    if (!story) return NextResponse.json({ error: "故事不存在" }, { status: 404 });
    if (!isWorkflowEnabled("planner")) return NextResponse.json({ error: "工作流「规划」未启用（AI 设置 → 工作流编辑器开启）" }, { status: 400 });
    const client = resolveClientFor("planner");
    const ready = client.ready();
    if (!ready.ok) return NextResponse.json({ error: ready.reason }, { status: 400 });
    const messages = [
      { role: "system" as const, content: "你是一位小说创作引导师。" },
      { role: "user" as const, content: questionsPrompt(story) }
    ];
    const result = await client.chatJSON<{ ready: boolean; questions?: { field: string; question: string }[]; note?: string }>(messages, { maxTokens: getFeatureMaxTokens("planner") });
    for (const q of result.questions ?? []) addQuestion(id, q.question);
    return NextResponse.json(result);
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
