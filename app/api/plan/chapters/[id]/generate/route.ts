import { NextRequest, NextResponse } from "next/server";
import { getChapter, getVolume } from "@/lib/services/outline";
import { generateChapterPlan } from "@/lib/services/chapterPlan";
import { resolveClientFor, isWorkflowEnabled } from "@/lib/services/settings";
import { withJob } from "@/lib/services/jobs";

type Ctx = { params: Promise<{ id: string }> };

/** 单章重推章纲 + 事件（只重跑这一章） */
export async function POST(req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  try {
    if (!isWorkflowEnabled("chapterOutline")) {
      return NextResponse.json({ error: "工作流「章纲 / 细纲」未启用（AI 设置 → 工作流编辑器开启）" }, { status: 400 });
    }
    const client = resolveClientFor("chapterOutline");
    const ready = client.ready();
    if (!ready.ok) return NextResponse.json({ error: ready.reason }, { status: 400 });
    const ch = getChapter(id);
    if (!ch) return NextResponse.json({ error: "章节不存在" }, { status: 404 });
    const vol = getVolume(ch.volume_id);
    if (!vol) return NextResponse.json({ error: "卷不存在" }, { status: 404 });
    const body = await req.json().catch(() => ({})) as { userIntent?: string };
    const result = await withJob(
      {
        kind: "chapter_plan",
        storyId: ch.story_id,
        volumeId: vol.id,
        chapterId: ch.id,
        label: `重推章纲 · 第 ${ch.chapter_no} 章《${ch.title || "未命名"}》`,
        workflow: "chapterOutline",
        model: client.model
      },
      (_update, signal) => generateChapterPlan(client, id, { userIntent: body.userIntent, signal })
    );
    return NextResponse.json({ result });
  } catch (e) {
    const msg = (e as Error).message;
    return NextResponse.json({ error: msg }, { status: msg.includes("正在进行中") ? 409 : 500 });
  }
}
