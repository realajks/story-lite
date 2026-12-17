import { NextRequest, NextResponse } from "next/server";
import { generateChapterDetail, generateChapterCard, chapterDetail } from "@/lib/services/detail";
import { getChapter } from "@/lib/services/outline";
import { resolveClientFor, isWorkflowEnabled } from "@/lib/services/settings";
import { withJob } from "@/lib/services/jobs";

type Ctx = { params: Promise<{ id: string }> };

export async function POST(req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  try {
    const ch = getChapter(id);
    if (!ch) return NextResponse.json({ error: "章节不存在" }, { status: 404 });
    if (!isWorkflowEnabled("planner")) return NextResponse.json({ error: "工作流「规划」未启用（AI 设置 → 工作流编辑器开启）" }, { status: 400 });
    const client = resolveClientFor("planner");
    const ready = client.ready();
    if (!ready.ok) return NextResponse.json({ error: ready.reason }, { status: 400 });
    const body = await req.json().catch(() => ({})) as { userIntent?: string; detailMethod?: string; cardOnly?: boolean; regenerateCard?: boolean };

    if (body.cardOnly) {
      const result = await withJob(
        { kind: "detail", storyId: ch.story_id, chapterId: ch.id, label: `重出第 ${ch.chapter_no} 章《${ch.title || "未命名"}》策划卡`, workflow: "planner", model: client.model },
        (_update, signal) => generateChapterCard(client, ch.story_id, id, { userIntent: body.userIntent, signal })
      );
      return NextResponse.json({ result, detail: chapterDetail(id) });
    }

    const result = await withJob(
      { kind: "detail", storyId: ch.story_id, chapterId: ch.id, label: `生成第 ${ch.chapter_no} 章《${ch.title || "未命名"}》细纲`, workflow: "planner", model: client.model },
      (_update, signal) => generateChapterDetail(client, ch.story_id, id, {
        userIntent: body.userIntent,
        detailMethod: body.detailMethod,
        regenerateCard: body.regenerateCard === true,
        signal
      })
    );
    return NextResponse.json({ result, detail: chapterDetail(id) });
  } catch (e) {
    const msg = (e as Error).message;
    const code = msg.includes("正在进行中") ? 409 : 500;
    return NextResponse.json({ error: msg }, { status: code });
  }
}
