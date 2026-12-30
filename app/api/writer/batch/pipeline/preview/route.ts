import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { selectBatchPipelineChapters } from "@/lib/services/batchChapterPipeline";
import { getChapterContent } from "@/lib/services/content";

/** 批量成章预检：返回本批将重写的未锁定章、跳过的锁定章与旧稿提示。 */
export async function POST(req: NextRequest) {
  try {
    const body = z.object({
      storyId: z.string().min(1).optional(),
      volumeId: z.string().min(1),
      startChapterId: z.string().min(1),
      count: z.number().int().min(1).max(50)
    }).parse(await req.json());
    const sel = selectBatchPipelineChapters(body.volumeId, body.startChapterId, body.count);
    if (body.storyId && sel.volume.story_id !== body.storyId) {
      return NextResponse.json({ error: "卷不属于当前故事" }, { status: 400 });
    }
    return NextResponse.json({
      volume: { id: sel.volume.id, vol_no: sel.volume.vol_no, title: sel.volume.title },
      selected: sel.selected.map((c) => ({
        id: c.id, chapter_no: c.chapter_no, title: c.title,
        settings_locked: Boolean(c.settings_locked),
        has_content: Boolean(getChapterContent(c.id)?.user_version?.trim() || getChapterContent(c.id)?.ai_draft?.trim())
      })),
      skippedLocked: sel.skippedLocked.map((c) => ({ id: c.id, chapter_no: c.chapter_no, title: c.title }))
    });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message || "预检失败" }, { status: 400 });
  }
}
