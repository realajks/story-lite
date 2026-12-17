import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { polishChapter } from "@/lib/review/polish";
import { getChapter } from "@/lib/services/outline";
import { resolveClientFor, isWorkflowEnabled } from "@/lib/services/settings";
import { withJob } from "@/lib/services/jobs";

type Ctx = { params: Promise<{ id: string }> };

export async function POST(req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  try {
    const ch = getChapter(id);
    if (!ch) return NextResponse.json({ error: "章节不存在" }, { status: 404 });
    if (!isWorkflowEnabled("polisher")) return NextResponse.json({ error: "工作流「polisher」未启用（AI 设置 → 工作流编辑器开启）" }, { status: 400 });
    const body = z.object({ instruction: z.string().optional().default(""), style: z.string().optional(), provider: z.string().optional() }).parse(await req.json());
    const client = resolveClientFor("polisher", body.provider);
    const ready = client.ready();
    if (!ready.ok) return NextResponse.json({ error: ready.reason }, { status: 400 });
    const result = await withJob(
      { kind: "polish", storyId: ch.story_id, chapterId: ch.id, label: `润色 · 第 ${ch.chapter_no} 章《${ch.title || "未命名"}》`, workflow: "polisher", model: client.model },
      (_update, signal) => polishChapter(client, id, body.instruction, body.style, signal)
    );
    return NextResponse.json(result);
  } catch (e) {
    const msg = (e as Error).message;
    const code = msg.includes("正在进行中") ? 409 : 500;
    return NextResponse.json({ error: msg }, { status: code });
  }
}
