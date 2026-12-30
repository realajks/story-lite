import { NextResponse } from "next/server";
import { z } from "zod";
import { getChapter } from "@/lib/services/outline";
import { backupContentFile, CHAPTER_LOCKED_MESSAGE, getChapterContent, saveChapterContent } from "@/lib/services/content";
import { getStoryReview } from "@/lib/review/storyReview";
import { findConflict } from "@/lib/services/jobs";
import { clearAllPendingAI } from "@/lib/services/pendingAI";

type Ctx = { params: Promise<{ id: string }> };

/** 作者确认后应用修订稿：校验报告/正文版本，备份旧稿，再写新稿。 */
export async function POST(req: Request, { params }: Ctx) {
  const { id } = await params;
  const chapter = getChapter(id);
  if (!chapter) return NextResponse.json({ error: "章节不存在" }, { status: 404 });
  if (chapter.locked) return NextResponse.json({ error: CHAPTER_LOCKED_MESSAGE }, { status: 409 });

  let body: { content: string; expected_updated_at: number; expected_reviewed_at?: number };
  try {
    body = z.object({
      content: z.string().min(1),
      expected_updated_at: z.number().int().nonnegative(),
      expected_reviewed_at: z.number().int().nonnegative().optional()
    }).parse(await req.json());
  } catch {
    return NextResponse.json({ error: "应用修订的参数格式不正确" }, { status: 400 });
  }

  const review = getStoryReview(id);
  if (!review.report || review.report.status !== "completed") {
    return NextResponse.json({ error: "复核报告不存在或未完成；请先重新复核" }, { status: 409 });
  }
  if (review.stale) {
    return NextResponse.json({ error: "复核报告已过期；请先重新复核后再应用修订" }, { status: 409 });
  }
  if (body.expected_reviewed_at && review.report.reviewed_at !== body.expected_reviewed_at) {
    return NextResponse.json({ error: "复核报告已更新；请重新生成修订对照" }, { status: 409 });
  }

  const current = getChapterContent(id);
  if ((current?.updated_at ?? 0) !== body.expected_updated_at) {
    return NextResponse.json({ error: "正文在生成修订期间已变化；请重新生成修订对照" }, { status: 409 });
  }
  if (!current) {
    return NextResponse.json({ error: "当前正文或复核报告状态异常，无法应用修订" }, { status: 409 });
  }

  const conflict =
    findConflict({ kind: "writer", storyId: chapter.story_id, chapterId: chapter.id }) ||
    findConflict({ kind: "polish", storyId: chapter.story_id, chapterId: chapter.id });
  if (conflict) {
    return NextResponse.json({ error: `「${conflict.label}」正在进行中，请等待任务完成后再应用修订。` }, { status: 409 });
  }

  if (!backupContentFile(id)) {
    return NextResponse.json({ error: "旧稿留档失败，已取消应用修订" }, { status: 500 });
  }
  const saved = saveChapterContent(id, body.content);
  if (!saved) return NextResponse.json({ error: "保存修订稿失败" }, { status: 500 });
  clearAllPendingAI(id);
  return NextResponse.json({ ok: true, backed_up: true, ...saved });
}
