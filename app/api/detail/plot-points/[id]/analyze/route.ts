import { NextRequest, NextResponse } from "next/server";
import { getPlotPoint } from "@/lib/services/detail";
import { getChapter } from "@/lib/services/outline";
import { resolveClientFor, isWorkflowEnabled } from "@/lib/services/settings";
import { withJob, type JobKind } from "@/lib/services/jobs";
import { analyzePlotPointSettings } from "@/lib/services/plotPointAnalyze";

type Ctx = { params: Promise<{ id: string }> };

/**
 * 剧情点细纲 AI 分析：根据作者改好的「情节概述」+ 本章设定/策划卡/卷总纲/前后拍/
 * 故事线/伏笔/人物，推算这一拍的其他细纲字段。
 * 只返回建议，不写库（前端填入编辑表单，作者确认「保存细纲」后才落盘）。
 */
export async function POST(req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  try {
    const pp = getPlotPoint(id);
    if (!pp) return NextResponse.json({ error: "剧情点不存在" }, { status: 404 });
    const ch = getChapter(pp.chapter_id);
    if (!ch) return NextResponse.json({ error: "章节不存在" }, { status: 404 });
    if (!(pp.summary ?? "").trim()) {
      return NextResponse.json({ error: "情节概述为空：请先填写「情节概述」，再点 AI 分析。" }, { status: 400 });
    }
    if (!isWorkflowEnabled("chapterOutline")) return NextResponse.json({ error: "工作流「章纲 / 细纲」未启用（AI 设置 → 工作流编辑器开启）" }, { status: 400 });
    const client = resolveClientFor("chapterOutline");
    const ready = client.ready();
    if (!ready.ok) return NextResponse.json({ error: ready.reason }, { status: 400 });
    const body = await req.json().catch(() => ({})) as { userIntent?: string };
    const result = await withJob(
      {
        kind: "chapter_analyze" as JobKind,
        storyId: ch.story_id,
        chapterId: ch.id,
        label: `分析第 ${ch.chapter_no} 章第 ${pp.seq} 拍细纲`,
        workflow: "chapterOutline",
        model: client.model
      },
      (_update, signal) => analyzePlotPointSettings(client, id, { signal, userIntent: body.userIntent })
    );
    return NextResponse.json(result);
  } catch (e) {
    const msg = (e as Error).message;
    const code = msg.includes("正在进行中") ? 409 : msg.includes("已中断") ? 499 : 500;
    return NextResponse.json({ error: msg }, { status: code });
  }
}
