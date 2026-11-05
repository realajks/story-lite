import { NextRequest, NextResponse } from "next/server";
import { runLearning } from "@/lib/review/learner";
import { getChapter } from "@/lib/services/outline";
import { resolveClientFor, isWorkflowEnabled } from "@/lib/services/settings";
import { withJob } from "@/lib/services/jobs";

type Ctx = { params: Promise<{ id: string }> };

export async function POST(req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  try {
    const ch = getChapter(id);
    if (!ch) return NextResponse.json({ error: "章节不存在" }, { status: 404 });
    if (!isWorkflowEnabled("learner")) return NextResponse.json({ error: "工作流「learner」未启用（AI 设置 → 工作流编辑器开启）" }, { status: 400 });
    const body = (await req.json().catch(() => ({}))) as { provider?: string; style?: string };
    const client = resolveClientFor("learner", body.provider);
    const ready = client.ready();
    if (!ready.ok) return NextResponse.json({ error: ready.reason }, { status: 400 });
    const result = await withJob(
      { kind: "learn", storyId: ch.story_id, chapterId: ch.id, label: `风格学习 · 第 ${ch.chapter_no} 章《${ch.title || "未命名"}》`, workflow: "learner", model: client.model },
      () => runLearning(client, id, body.style)
    );
    return NextResponse.json({ result });
  } catch (e) {
    const msg = (e as Error).message;
    const code = msg.includes("正在进行中") ? 409 : 500;
    return NextResponse.json({ error: msg }, { status: code });
  }
}
