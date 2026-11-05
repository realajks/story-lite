import { NextRequest, NextResponse } from "next/server";
import { runReview } from "@/lib/review/reviewer";
import { getChapter } from "@/lib/services/outline";
import { resolveClientFor, isWorkflowEnabled } from "@/lib/services/settings";
import { withJob } from "@/lib/services/jobs";

type Ctx = { params: Promise<{ id: string }> };

export async function POST(req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  try {
    const ch = getChapter(id);
    if (!ch) return NextResponse.json({ error: "章节不存在" }, { status: 404 });
    if (!isWorkflowEnabled("reviewer")) return NextResponse.json({ error: "工作流「reviewer」未启用（AI 设置 → 工作流编辑器开启）" }, { status: 400 });
    const body = (await req.json().catch(() => ({}))) as { provider?: string; style?: string };
    const client = resolveClientFor("reviewer", body.provider);
    const review = await withJob(
      { kind: "review", storyId: ch.story_id, chapterId: ch.id, label: `文风审查 · 第 ${ch.chapter_no} 章《${ch.title || "未命名"}》`, workflow: "reviewer", model: client.model },
      () => runReview(client, id, body.style)
    );
    return NextResponse.json({ review });
  } catch (e) {
    const msg = (e as Error).message;
    const code = msg.includes("正在进行中") ? 409 : 500;
    return NextResponse.json({ error: msg }, { status: code });
  }
}
