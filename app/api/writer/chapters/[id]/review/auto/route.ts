import { NextResponse } from "next/server";
import { getChapter } from "@/lib/services/outline";
import { markStoryReviewIncomplete } from "@/lib/review/storyReview";
import { readStoryReviewAutoHistory, runStoryReviewAuto } from "@/lib/review/storyReviewAuto";
import { isWorkflowEnabled, resolveClientFor } from "@/lib/services/settings";
import { findConflict, withJob } from "@/lib/services/jobs";
import { clearPendingAI } from "@/lib/services/pendingAI";
import { CHAPTER_LOCKED_MESSAGE } from "@/lib/services/content";

type Ctx = { params: Promise<{ id: string }> };

/** 读取最近一次自动修订的逐版评分记录。 */
export async function GET(_req: Request, { params }: Ctx) {
  const { id } = await params;
  if (!getChapter(id)) return NextResponse.json({ error: "章节不存在" }, { status: 404 });
  try {
    return NextResponse.json({ history: readStoryReviewAutoHistory(id) });
  } catch {
    return NextResponse.json({ error: "读取自动修订记录失败" }, { status: 500 });
  }
}

/**
 * 自动复核修订：复核 → 未达 85 分则按报告修订并写回 → 再复核，直至达标或达到轮数上限。
 * 每轮写回前旧稿自动留档（content.json.legacy-<时间>）。
 */
export async function POST(req: Request, { params }: Ctx) {
  const { id } = await params;
  const chapter = getChapter(id);
  if (!chapter) return NextResponse.json({ error: "章节不存在" }, { status: 404 });
  if (chapter.locked) return NextResponse.json({ error: CHAPTER_LOCKED_MESSAGE }, { status: 409 });
  const style = (await req.json().catch(() => ({})) as { style?: unknown }).style;
  const styleName = typeof style === "string" && style.trim() ? style.trim() : undefined;

  const conflict = findConflict({ kind: "story_review", storyId: chapter.story_id, chapterId: chapter.id });
  if (conflict) {
    return NextResponse.json({ error: `「${conflict.label}」正在进行中，请等待任务完成后再自动修订。` }, { status: 409 });
  }
  clearPendingAI(id, "review_revision");

  try {
    if (!isWorkflowEnabled("polisher")) {
      return NextResponse.json(await markStoryReviewIncomplete(id, "「润色 / 文字与剧情复核」工作流未启用，自动修订未开始。", { failure_stage: "disabled" }));
    }
    const client = resolveClientFor("polisher");
    if (!client.ready().ok) {
      return NextResponse.json(await markStoryReviewIncomplete(id, "文字与剧情复核模型暂不可用，自动修订未开始。", { failure_stage: "model_unavailable" }));
    }
    const result = await withJob(
      {
        kind: "story_review",
        action: "auto_fix",
        storyId: chapter.story_id,
        chapterId: chapter.id,
        label: `自动复核修订 · 第 ${chapter.chapter_no} 章《${chapter.title || "未命名"}》`,
        workflow: "polisher",
        model: client.model
      },
      (update, signal) =>
        runStoryReviewAuto(client, id, {
          signal,
          style: styleName,
          onProgress: (progress) => update({ label: progress.label })
        })
    );
    return NextResponse.json(result);
  } catch (e) {
    const message = (e as Error).message || "自动复核修订失败";
    if (message.includes("正在进行中")) {
      return NextResponse.json({ error: message }, { status: 409 });
    }
    try {
      return NextResponse.json(await markStoryReviewIncomplete(id, `自动复核修订失败，已停止。原因：${message.slice(0, 300)}`, { failure_stage: "request" }));
    } catch {
      return NextResponse.json({ error: "自动复核修订失败；报告状态无法保存" }, { status: 500 });
    }
  }
}
