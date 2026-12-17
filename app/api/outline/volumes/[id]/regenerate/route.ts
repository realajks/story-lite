import { NextRequest, NextResponse } from "next/server";
import { getVolume, regenerateVolumeChapters, outlineTree } from "@/lib/services/outline";
import { resolveClientFor, isWorkflowEnabled } from "@/lib/services/settings";
import { withJob } from "@/lib/services/jobs";
import { cleanupForVolumeRegen } from "@/lib/services/replanCleanup";

type Ctx = { params: Promise<{ id: string }> };

export async function POST(req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  try {
    if (!isWorkflowEnabled("planner")) return NextResponse.json({ error: "工作流「规划」未启用（AI 设置 → 工作流编辑器开启）" }, { status: 400 });
    const client = resolveClientFor("planner");
    const ready = client.ready();
    if (!ready.ok) return NextResponse.json({ error: ready.reason }, { status: 400 });
    const vol = getVolume(id);
    if (!vol) return NextResponse.json({ error: "卷不存在" }, { status: 404 });
    const body = await req.json().catch(() => ({})) as { userIntent?: string; draft?: {
      core_conflict_confirmed: string;
      start_end_confirmed: string;
      climax_confirmed: string;
      subplot_confirmed: string;
      hooks_confirmed: string;
    } };
    // 快照"将被归档"的旧章 id（锁定章保留、不参与作废清理；失败不动）
    const archivedIds = vol.chapters.filter((c) => !c.locked).map((c) => c.id);
    const result = await withJob(
      { kind: "volume_regen", storyId: vol.story_id, volumeId: vol.id, label: `生成第 ${vol.vol_no} 卷《${vol.title || "未命名"}》章纲`, workflow: "planner", model: client.model },
      (_update, signal) => regenerateVolumeChapters(client, id, { userIntent: body.userIntent, draft: body.draft, signal })
    );
    // AI 成功 → 旧章作废：章级便签提升/旧章伏笔删/经历清（卷级便签保留——卷仍在）
    const cleanup = cleanupForVolumeRegen(vol.story_id, archivedIds);
    return NextResponse.json({ result, tree: outlineTree(vol.story_id), cleanup });
  } catch (e) {
    const msg = (e as Error).message;
    const code = msg.includes("正在进行中") ? 409 : 500;
    return NextResponse.json({ error: msg }, { status: code });
  }
}
