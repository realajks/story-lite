import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getChapter } from "@/lib/services/outline";
import { getDeAIReport, reviseChapterFromDeAI } from "@/lib/deai/deai";
import { isWorkflowEnabled, resolveClientFor } from "@/lib/services/settings";
import { findConflict, withJob } from "@/lib/services/jobs";
import { clearPendingAI, readPendingAI, writePendingAI } from "@/lib/services/pendingAI";

type Ctx = { params: Promise<{ id: string }> };

/** 读取待应用的去AI味修订对照（切页/刷新后可恢复） */
export async function GET(_req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  if (!getChapter(id)) return NextResponse.json({ error: "章节不存在" }, { status: 404 });
  try {
    return NextResponse.json({ result: readPendingAI(id, "deai_revision") });
  } catch {
    return NextResponse.json({ error: "读取待应用的去AI味修订对照失败" }, { status: 500 });
  }
}

/** 放弃待应用的去AI味修订对照 */
export async function DELETE(_req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  if (!getChapter(id)) return NextResponse.json({ error: "章节不存在" }, { status: 404 });
  try {
    clearPendingAI(id, "deai_revision");
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ error: "清除待应用的去AI味修订对照失败" }, { status: 500 });
  }
}

/** 第二阶段：按勾选的检测建议生成修订对照，确认后才由 apply 写入正文。 */
export async function POST(req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  const chapter = getChapter(id);
  if (!chapter) return NextResponse.json({ error: "章节不存在" }, { status: 404 });
  let body: { issue_ids?: string[]; style?: string };
  try {
    body = z.object({
      issue_ids: z.array(z.string()).optional(),
      style: z.string().optional()
    }).parse(await req.json().catch(() => ({})));
  } catch {
    return NextResponse.json({ error: "去AI味改写的参数格式不正确" }, { status: 400 });
  }

  const review = getDeAIReport(id);
  if (!review.report || review.report.status !== "completed") {
    return NextResponse.json({ error: "请先完成去AI味检测，再按建议修改正文" }, { status: 409 });
  }
  if (review.stale) {
    return NextResponse.json({ error: "去AI味检测报告已过期；请先重新检测，再按最新建议修改正文" }, { status: 409 });
  }
  const ids = body.issue_ids?.length ? body.issue_ids : review.report.issues.map((issue) => issue.id);
  if (ids.length === 0) return NextResponse.json({ error: "没有勾选任何去AI味建议" }, { status: 400 });
  if (!ids.some((issueId) => review.report!.issues.some((issue) => issue.id === issueId))) {
    return NextResponse.json({ error: "勾选的建议不在当前检测报告中，请重新检测" }, { status: 409 });
  }
  if (!isWorkflowEnabled("deai") || !isWorkflowEnabled("deaiRevise")) {
    return NextResponse.json({ error: "「去AI味 · 检测 / 改写」工作流未启用（AI 设置 → 工作流编辑器开启）" }, { status: 400 });
  }
  const client = resolveClientFor("deaiRevise");
  const ready = client.ready();
  if (!ready.ok) return NextResponse.json({ error: ready.reason }, { status: 400 });
  const conflict = findConflict({ kind: "deai", storyId: chapter.story_id, chapterId: chapter.id });
  if (conflict) {
    return NextResponse.json({ error: `「${conflict.label}」正在进行中，请等待任务完成后再改写。` }, { status: 409 });
  }

  try {
    clearPendingAI(id, "deai_revision");
    const result = await withJob(
      {
        kind: "deai",
        action: "revise",
        storyId: chapter.story_id,
        chapterId: chapter.id,
        label: `按去AI味建议改写 · 第 ${chapter.chapter_no} 章《${chapter.title || "未命名"}》`,
        workflow: "deaiRevise",
        model: client.model
      },
      (_update, signal) => reviseChapterFromDeAI(client, id, { issueIds: ids, style: body.style, signal })
    );
    writePendingAI(id, "deai_revision", result);
    return NextResponse.json(result);
  } catch (e) {
    const message = (e as Error).message || "按建议修改正文失败";
    const status = /正在进行中|报告已过期|请先完成去AI味检测/.test(message) ? 409 : 500;
    return NextResponse.json({ error: message }, { status });
  }
}
