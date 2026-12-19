import { NextRequest, NextResponse } from "next/server";
import { getVolume } from "@/lib/services/outline";
import { generateVolumePlans } from "@/lib/services/chapterPlan";
import { resolveClientFor, isWorkflowEnabled } from "@/lib/services/settings";
import { withJob } from "@/lib/services/jobs";

type Ctx = { params: Promise<{ id: string }> };

/**
 * 实验管线：按卷一次性推演「章纲 + 事件表」（1 次 AI 调用），写回每章 chapter.plan。
 * 不覆盖旧章纲 summary / 旧细纲，便于同章对照。
 */
export async function POST(req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  try {
    if (!isWorkflowEnabled("chapterOutline")) {
      return NextResponse.json({ error: "工作流「章纲 / 细纲」未启用（AI 设置 → 工作流编辑器开启）" }, { status: 400 });
    }
    const client = resolveClientFor("chapterOutline");
    const ready = client.ready();
    if (!ready.ok) return NextResponse.json({ error: ready.reason }, { status: 400 });
    const vol = getVolume(id);
    if (!vol) return NextResponse.json({ error: "卷不存在" }, { status: 404 });
    const body = await req.json().catch(() => ({})) as { userIntent?: string };
    const result = await withJob(
      {
        kind: "chapter_plan",
        storyId: vol.story_id,
        volumeId: vol.id,
        label: `推演第 ${vol.vol_no} 卷《${vol.title || "未命名"}》章纲与事件`,
        workflow: "chapterOutline",
        model: client.model
      },
      (_update, signal) => generateVolumePlans(client, id, { userIntent: body.userIntent, signal })
    );
    return NextResponse.json({ result });
  } catch (e) {
    const msg = (e as Error).message;
    return NextResponse.json({ error: msg }, { status: msg.includes("正在进行中") ? 409 : 500 });
  }
}
