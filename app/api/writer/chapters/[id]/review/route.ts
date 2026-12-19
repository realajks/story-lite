import { NextResponse } from "next/server";
import { getChapter } from "@/lib/services/outline";
import { getStoryReview, markStoryReviewIncomplete, runStoryReview } from "@/lib/review/storyReview";
import { isWorkflowEnabled, resolveClientFor } from "@/lib/services/settings";
import { findConflict, withJob } from "@/lib/services/jobs";
import { clearPendingAI } from "@/lib/services/pendingAI";

type Ctx = { params: Promise<{ id: string }> };

/** GET the latest read-only report and whether its inputs still match the chapter. */
export async function GET(_req: Request, { params }: Ctx) {
  const { id } = await params;
  if (!getChapter(id)) return NextResponse.json({ error: "章节不存在" }, { status: 404 });
  try {
    return NextResponse.json(getStoryReview(id));
  } catch {
    return NextResponse.json({ error: "读取文字与剧情复核报告失败" }, { status: 500 });
  }
}

/** POST runs a manual review; failures are stored and returned as incomplete, never as passed. */
export async function POST(_req: Request, { params }: Ctx) {
  const { id } = await params;
  const chapter = getChapter(id);
  if (!chapter) return NextResponse.json({ error: "章节不存在" }, { status: 404 });
  const conflict = findConflict({ kind: "story_review", storyId: chapter.story_id, chapterId: chapter.id });
  if (conflict) {
    return NextResponse.json({ error: `「${conflict.label}」正在进行中，请等待任务完成后再复核。` }, { status: 409 });
  }
  // 新复核开始后，上一份复核报告对应的待应用修订作废
  clearPendingAI(id, "review_revision");

  try {
    if (!isWorkflowEnabled("polisher")) {
      return NextResponse.json(await markStoryReviewIncomplete(id, "「润色 / 文字与剧情复核」工作流未启用，复核未完成。", { failure_stage: "disabled" }));
    }
    const client = resolveClientFor("polisher");
    if (!client.ready().ok) {
      return NextResponse.json(await markStoryReviewIncomplete(id, "文字与剧情复核模型暂不可用，复核未完成。", { failure_stage: "model_unavailable" }));
    }
    const result = await withJob(
      {
        kind: "story_review",
        storyId: chapter.story_id,
        chapterId: chapter.id,
        label: `文字与剧情复核 · 第 ${chapter.chapter_no} 章《${chapter.title || "未命名"}》`,
        workflow: "polisher",
        model: client.model
      },
      (_update, signal) => runStoryReview(client, id, signal)
    );
    return NextResponse.json(result);
  } catch (e) {
    const message = (e as Error).message || "复核请求失败";
    if (message.includes("正在进行中")) {
      return NextResponse.json({ error: message }, { status: 409 });
    }
    try {
      return NextResponse.json(await markStoryReviewIncomplete(id, "复核请求失败，未完成。", { failure_stage: "request" }));
    } catch {
      return NextResponse.json({ error: "复核未完成；报告状态无法保存" }, { status: 500 });
    }
  }
}
