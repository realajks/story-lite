import { NextRequest, NextResponse } from "next/server";
import { getChapter } from "@/lib/services/outline";
import { generateStoryboard } from "@/lib/services/storyboard";
import { resolveClientFor, isWorkflowEnabled } from "@/lib/services/settings";
import { withJob } from "@/lib/services/jobs";

type Ctx = { params: Promise<{ id: string }> };

export async function POST(req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  try {
    const ch = getChapter(id);
    if (!ch) return NextResponse.json({ error: "章节不存在" }, { status: 404 });
    if (!(ch.summary || "").trim()) {
      return NextResponse.json({ error: "本章剧情概要为空，请先在章设定里填写「本章剧情概要」" }, { status: 400 });
    }
    if (!isWorkflowEnabled("chapterOutline")) {
      return NextResponse.json({ error: "工作流「章纲 / 细纲」未启用（AI 设置 → 工作流编辑器开启）" }, { status: 400 });
    }
    const client = resolveClientFor("chapterOutline");
    const ready = client.ready();
    if (!ready.ok) return NextResponse.json({ error: ready.reason }, { status: 400 });
    const body = await req.json().catch(() => ({})) as { userIntent?: string; method?: string };
    const result = await withJob(
      {
        kind: "storyboard",
        storyId: ch.story_id,
        chapterId: ch.id,
        label: `生成第 ${ch.chapter_no} 章《${ch.title || "未命名"}》分镜细纲`,
        workflow: "chapterOutline",
        model: client.model
      },
      (_update, signal) => generateStoryboard(client, id, {
        userIntent: body.userIntent,
        method: typeof body.method === "string" && body.method.trim() ? body.method.trim() : undefined,
        signal
      })
    );
    return NextResponse.json({ storyboard: result.storyboard, warnings: result.warnings });
  } catch (e) {
    const msg = (e as Error).message;
    const code = msg.includes("正在进行中") ? 409 : 500;
    return NextResponse.json({ error: msg }, { status: code });
  }
}
