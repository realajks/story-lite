import { NextResponse } from "next/server";
import { getChapter } from "@/lib/services/outline";
import { getStoryReview } from "@/lib/review/storyReview";
import { reviseChapterFromReview } from "@/lib/review/reviewRevision";
import { isWorkflowEnabled, resolveClientFor } from "@/lib/services/settings";
import { findConflict, withJob } from "@/lib/services/jobs";
import { clearPendingAI, readPendingAI, writePendingAI } from "@/lib/services/pendingAI";

type Ctx = { params: Promise<{ id: string }> };

/** 读取待应用的修订对照（按复核报告修改润色完成但用户切页/刷新后恢复） */
export async function GET(_req: Request, { params }: Ctx) {
  const { id } = await params;
  if (!getChapter(id)) return NextResponse.json({ error: "章节不存在" }, { status: 404 });
  try {
    return NextResponse.json({ result: readPendingAI(id, "review_revision") });
  } catch {
    return NextResponse.json({ error: "读取待应用修订对照失败" }, { status: 500 });
  }
}

/** 放弃待应用的修订对照 */
export async function DELETE(_req: Request, { params }: Ctx) {
  const { id } = await params;
  if (!getChapter(id)) return NextResponse.json({ error: "章节不存在" }, { status: 404 });
  try {
    clearPendingAI(id, "review_revision");
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ error: "清除待应用修订对照失败" }, { status: 500 });
  }
}

/** 只生成“按复核报告修订”的对照稿，不直接覆盖正文；应用由 apply 路由在作者确认后执行。 */
export async function POST(req: Request, { params }: Ctx) {
  const { id } = await params;
  const chapter = getChapter(id);
  if (!chapter) return NextResponse.json({ error: "章节不存在" }, { status: 404 });
  const style = (await req.json().catch(() => ({})) as { style?: unknown }).style;
  const styleName = typeof style === "string" && style.trim() ? style.trim() : undefined;

  const review = getStoryReview(id);
  if (!review.report || review.report.status !== "completed") {
    return NextResponse.json({ error: "请先完成文字与剧情复核，再按报告修改正文" }, { status: 409 });
  }
  if (review.stale) {
    return NextResponse.json({ error: "复核报告已过期；请先重新复核，再按最新报告修改正文" }, { status: 409 });
  }
  if (!isWorkflowEnabled("polisher")) {
    return NextResponse.json({ error: "「润色」工作流未启用（AI 设置 → 工作流编辑器开启）" }, { status: 400 });
  }
  const client = resolveClientFor("polisher");
  const ready = client.ready();
  if (!ready.ok) return NextResponse.json({ error: ready.reason }, { status: 400 });

  const conflict =
    findConflict({ kind: "writer", storyId: chapter.story_id, chapterId: chapter.id }) ||
    findConflict({ kind: "polish", storyId: chapter.story_id, chapterId: chapter.id });
  if (conflict) {
    return NextResponse.json({ error: `「${conflict.label}」正在进行中，请等待任务完成后再修订。` }, { status: 409 });
  }

  try {
    clearPendingAI(id, "review_revision");
    const result = await withJob(
      {
        kind: "polish",
        action: "review_revise",
        storyId: chapter.story_id,
        chapterId: chapter.id,
        label: `按复核修订 · 第 ${chapter.chapter_no} 章《${chapter.title || "未命名"}》`,
        workflow: "polisher",
        model: client.model
      },
      (_update, signal) => reviseChapterFromReview(client, id, { signal, style: styleName })
    );
    writePendingAI(id, "review_revision", result);
    return NextResponse.json(result);
  } catch (e) {
    const message = (e as Error).message || "生成修订稿失败";
    const status = /正在进行中|复核报告已过期|请先完成文字与剧情复核/.test(message) ? 409 : 500;
    return NextResponse.json({ error: message }, { status });
  }
}
