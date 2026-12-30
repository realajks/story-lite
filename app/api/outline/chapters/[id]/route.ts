import { NextRequest, NextResponse } from "next/server";
import { getChapter, updateChapter } from "@/lib/services/outline";
import { cascadeDeleteChapters } from "@/lib/services/chapterCascade";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  const ch = getChapter(id);
  if (!ch) return NextResponse.json({ error: "章节不存在" }, { status: 404 });
  return NextResponse.json({ chapter: ch });
}

export async function PATCH(req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  const body = await req.json().catch(() => ({})) as Record<string, unknown>;
  // 布尔锁统一归一化，避免字符串 "false" 被当作真值
  const toBool = (v: unknown) => v === true || v === "true" || v === 1 || v === "1";
  if ("settings_locked" in body) body.settings_locked = toBool(body.settings_locked);
  if ("locked" in body) body.locked = toBool(body.locked);
  const ch = updateChapter(id, body as never);
  if (!ch) return NextResponse.json({ error: "章节不存在" }, { status: 404 });
  return NextResponse.json({ chapter: ch });
}

/** 删除章节（级联）：章目录留档 + 伏笔按埋设/呼应关系级联 + 角色经历/故事线节点/待确认候选清除 + 便签提升 + 故事级快照 */
export async function DELETE(_req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  const ch = getChapter(id);
  if (!ch) return NextResponse.json({ error: "章节不存在" }, { status: 404 });
  const storyId = ch.story_id;
  const report = cascadeDeleteChapters(storyId, [id]);
  if (report.deleted === 0) return NextResponse.json({ error: "删除失败（章目录留档失败）" }, { status: 500 });
  return NextResponse.json({
    ok: true,
    storyId,
    notesMoved: report.notesMoved,
    foreshadowsRemoved: report.foreshadowsRemoved,
    foreshadowRepliesRemoved: report.foreshadowRepliesRemoved,
    storylineEventsRemoved: report.storylineEventsRemoved,
    characterEventsRemoved: report.characterEventsRemoved,
    pendingRemoved: report.pendingRemoved,
    storylinesNowEmpty: report.storylinesNowEmpty,
    snapshotDir: report.snapshotDir ? report.snapshotDir.split("/").pop() : undefined
  });
}
