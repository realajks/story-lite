import { NextRequest, NextResponse } from "next/server";
import { getVolume, generateVolumeSynopsis } from "@/lib/services/outline";
import { resolveClientFor, isWorkflowEnabled } from "@/lib/services/settings";
import { withJob } from "@/lib/services/jobs";

type Ctx = { params: Promise<{ id: string }> };

/**
 * 生成单卷详细总纲（treatment）。
 * 只返回草稿，不落库：作者在卷总纲编辑框确认后再点「仅保存总纲」，
 * 避免 AI 直接覆盖作者手写的总纲。
 */
export async function POST(req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  try {
    if (!isWorkflowEnabled("planner")) return NextResponse.json({ error: "工作流「规划」未启用（AI 设置 → 工作流编辑器开启）" }, { status: 400 });
    const client = resolveClientFor("planner");
    const ready = client.ready();
    if (!ready.ok) return NextResponse.json({ error: ready.reason }, { status: 400 });
    const vol = getVolume(id);
    if (!vol) return NextResponse.json({ error: "卷不存在" }, { status: 404 });
    const body = await req.json().catch(() => ({})) as { userIntent?: string; detailLevel?: "standard" | "detailed" };
    const result = await withJob(
      {
        kind: "volume_synopsis",
        storyId: vol.story_id,
        volumeId: vol.id,
        label: `生成第 ${vol.vol_no} 卷《${vol.title || "未命名"}》详细总纲`,
        workflow: "planner",
        model: client.model
      },
      (_update, signal) => generateVolumeSynopsis(client, id, { userIntent: body.userIntent, detailLevel: body.detailLevel, signal })
    );
    return NextResponse.json({ result, volume_id: vol.id });
  } catch (e) {
    const msg = (e as Error).message;
    return NextResponse.json({ error: msg }, { status: msg.includes("正在进行中") ? 409 : 500 });
  }
}
