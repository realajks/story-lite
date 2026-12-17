import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getChapters, outlineTree } from "@/lib/services/outline";
import { getStory } from "@/lib/services/story";
import { isBusy } from "@/lib/services/jobs";
import { cascadeDeleteChapters } from "@/lib/services/chapterCascade";

type Ctx = { params: Promise<{ storyId: string }> };

/**
 * 批量删除章节（级联）：
 * - 每章按单章删除语义：章目录 .legacy-<ts> 留档可回滚；章下便签提升到故事级；
 *   **伏笔按其与章的关系级联**：埋设于被删章的伏笔整条删除，其他伏笔中「呼应于被删章」的呼应记录删除；
 *   角色经历、故事线节点、待确认伏笔候选按章清除；
 * - 删除前自动写故事级快照（stories/<folder>/archive/chapter-delete-<ts>/）；
 * - 同故事有 AI 任务在跑（规划/成章等）时拒绝（409）；
 * - 返回逐章结果 + 级联计数 + 最新大纲树。
 */
export async function POST(req: NextRequest, { params }: Ctx) {
  const { storyId } = await params;
  try {
    const story = getStory(storyId);
    if (!story) return NextResponse.json({ error: "故事不存在" }, { status: 404 });
    const body = z.object({ chapterIds: z.array(z.string().min(1)).min(1).max(500) }).parse(await req.json());
    const ids = [...new Set(body.chapterIds)];

    if (isBusy({ storyId })) {
      return NextResponse.json({ error: "该故事有 AI 任务正在进行中，请等待完成或先中断后再批量删除。" }, { status: 409 });
    }

    const own = new Map(getChapters(storyId).map((c) => [c.id, c]));
    const failed: { id: string; error: string }[] = [];
    const known = ids.filter((id) => own.has(id));
    for (const id of ids) {
      if (!own.has(id)) failed.push({ id, error: "章节不存在或不属于该故事" });
    }
    const report = cascadeDeleteChapters(storyId, known);
    const remaining = new Set(getChapters(storyId).map((c) => c.id));
    const deleted = known
      .filter((id) => !remaining.has(id))
      .map((id) => {
        const ch = own.get(id)!;
        return { id, chapter_no: ch.chapter_no, title: ch.title };
      });
    for (const id of known) {
      if (remaining.has(id)) failed.push({ id, error: "删除失败（章目录留档失败）" });
    }

    return NextResponse.json({
      ok: true,
      deleted,
      failed,
      notesMoved: report.notesMoved,
      foreshadowsRemoved: report.foreshadowsRemoved,
      foreshadowRepliesRemoved: report.foreshadowRepliesRemoved,
      storylineEventsRemoved: report.storylineEventsRemoved,
      characterEventsRemoved: report.characterEventsRemoved,
      pendingRemoved: report.pendingRemoved,
      storylinesNowEmpty: report.storylinesNowEmpty,
      snapshotDir: report.snapshotDir ? report.snapshotDir.split("/").pop() : undefined,
      tree: outlineTree(storyId)
    });
  } catch (e) {
    const msg = (e as Error).message;
    const isValidation = e && typeof e === "object" && "issues" in e;
    return NextResponse.json({ error: isValidation ? "参数错误：请选择至少一个章节（最多 500 个）" : msg }, { status: isValidation ? 400 : 500 });
  }
}
