import { NextRequest, NextResponse } from "next/server";
import { getChapter } from "@/lib/services/outline";
import { resolveClientFor, isWorkflowEnabled } from "@/lib/services/settings";
import { withJob, type JobKind } from "@/lib/services/jobs";
import { analyzeChapterSettings } from "@/lib/services/chapterAnalyze";

type Ctx = { params: Promise<{ id: string }> };

/**
 * 章设定 AI 分析：根据「本章剧情概要」+ 卷总纲/前后章/故事线/伏笔/人物，
 * 推算属性标签、读者情绪、情绪强度、情绪走向 + 章级结构字段。
 * 只返回建议，不写库（前端填入表单、作者确认后再保存）。
 */
export async function POST(req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  try {
    const ch = getChapter(id);
    if (!ch) return NextResponse.json({ error: "章节不存在" }, { status: 404 });
    if (ch.settings_locked) {
      return NextResponse.json({ error: "本章章设定已锁定：请在章设定里先解除锁定，再做 AI 分析（手动修改不受影响）。" }, { status: 409 });
    }
    if (!(ch.summary ?? "").trim()) {
      return NextResponse.json({ error: "本章剧情概要为空：请先填写「本章剧情概要」，再点 AI 分析。" }, { status: 400 });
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
        label: `分析第 ${ch.chapter_no} 章《${ch.title || "未命名"}》设定`,
        workflow: "chapterOutline",
        model: client.model
      },
      (_update, signal) => analyzeChapterSettings(client, id, { signal, userIntent: body.userIntent })
    );
    return NextResponse.json(result);
  } catch (e) {
    const msg = (e as Error).message;
    const code = msg.includes("正在进行中") ? 409 : msg.includes("已中断") ? 499 : 500;
    return NextResponse.json({ error: msg }, { status: code });
  }
}
