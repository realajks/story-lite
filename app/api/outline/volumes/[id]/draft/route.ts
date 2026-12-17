import { NextRequest, NextResponse } from "next/server";
import { getVolume, generateVolumeDraft } from "@/lib/services/outline";
import { resolveClientFor, isWorkflowEnabled } from "@/lib/services/settings";
import { withJob } from "@/lib/services/jobs";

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
    const body = await req.json().catch(() => ({})) as { userIntent?: string };
    const result = await withJob(
      { kind: "volume_draft", storyId: vol.story_id, volumeId: vol.id, label: `生成第 ${vol.vol_no} 卷《${vol.title || "未命名"}》草案`, workflow: "planner", model: client.model },
      (_update, signal) => generateVolumeDraft(client, id, { userIntent: body.userIntent, signal })
    );
    return NextResponse.json({ result });
  } catch (e) {
    const msg = (e as Error).message;
    const code = msg.includes("正在进行中") ? 409 : 500;
    return NextResponse.json({ error: msg }, { status: code });
  }
}
