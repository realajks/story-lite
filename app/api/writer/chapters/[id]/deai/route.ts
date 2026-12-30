import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getChapter } from "@/lib/services/outline";
import { getDeAIReport, markDeAIIncomplete, runDeAIDetection } from "@/lib/deai/deai";
import { isWorkflowEnabled, resolveClientFor } from "@/lib/services/settings";
import { findConflict, withJob } from "@/lib/services/jobs";
import { clearPendingAI } from "@/lib/services/pendingAI";

type Ctx = { params: Promise<{ id: string }> };

/** 读取最新去AI味检测报告与过期状态 */
export async function GET(_req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  if (!getChapter(id)) return NextResponse.json({ error: "章节不存在" }, { status: 404 });
  try {
    return NextResponse.json(getDeAIReport(id));
  } catch {
    return NextResponse.json({ error: "读取去AI味检测报告失败" }, { status: 500 });
  }
}

/** 第一阶段：检测、标识并给出建议；只读，不修改正文。 */
export async function POST(req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  const chapter = getChapter(id);
  if (!chapter) return NextResponse.json({ error: "章节不存在" }, { status: 404 });
  let body: { template?: string; style?: string };
  try {
    body = z.object({ template: z.string().optional(), style: z.string().optional() }).parse(await req.json().catch(() => ({})));
  } catch {
    return NextResponse.json({ error: "去AI味检测的参数格式不正确" }, { status: 400 });
  }
  const conflict = findConflict({ kind: "deai", storyId: chapter.story_id, chapterId: chapter.id });
  if (conflict) {
    return NextResponse.json({ error: `「${conflict.label}」正在进行中，请等待任务完成后再检测。` }, { status: 409 });
  }
  clearPendingAI(id, "deai_revision");
  try {
    if (!isWorkflowEnabled("deai")) {
      return NextResponse.json(await markDeAIIncomplete(id, "「去AI味」工作流未启用，检测未完成。", { failure_stage: "disabled" }, body.template));
    }
    const client = resolveClientFor("deai");
    const ready = client.ready();
    if (!ready.ok) {
      return NextResponse.json(await markDeAIIncomplete(id, "去AI味模型暂不可用，检测未完成。", { failure_stage: "model_unavailable" }, body.template));
    }
    const result = await withJob(
      {
        kind: "deai",
        action: "detect",
        storyId: chapter.story_id,
        chapterId: chapter.id,
        label: `去AI味检测 · 第 ${chapter.chapter_no} 章《${chapter.title || "未命名"}》`,
        workflow: "deai",
        model: client.model
      },
      (_update, signal) => runDeAIDetection(client, id, { templateName: body.template, style: body.style, signal })
    );
    return NextResponse.json(result);
  } catch (e) {
    const message = (e as Error).message || "去AI味检测失败";
    const status = message.includes("正在进行中") ? 409 : 500;
    return NextResponse.json({ error: message }, { status });
  }
}
