import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { polishChapter } from "@/lib/review/polish";
import { getChapter } from "@/lib/services/outline";
import { resolveClientFor, isWorkflowEnabled } from "@/lib/services/settings";
import { withJob } from "@/lib/services/jobs";
import { clearPendingAI, readPendingAI, writePendingAI } from "@/lib/services/pendingAI";

type Ctx = { params: Promise<{ id: string }> };

/** 读取待应用的润色对照（后台润色完成但用户切页/刷新后恢复） */
export async function GET(_req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  if (!getChapter(id)) return NextResponse.json({ error: "章节不存在" }, { status: 404 });
  try {
    return NextResponse.json({ result: readPendingAI(id, "polish") });
  } catch {
    return NextResponse.json({ error: "读取待应用润色结果失败" }, { status: 500 });
  }
}

/** 放弃待应用的润色对照 */
export async function DELETE(_req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  if (!getChapter(id)) return NextResponse.json({ error: "章节不存在" }, { status: 404 });
  try {
    clearPendingAI(id, "polish");
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ error: "清除待应用润色结果失败" }, { status: 500 });
  }
}

export async function POST(req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  try {
    const ch = getChapter(id);
    if (!ch) return NextResponse.json({ error: "章节不存在" }, { status: 404 });
    if (!isWorkflowEnabled("polisher")) return NextResponse.json({ error: "工作流「polisher」未启用（AI 设置 → 工作流编辑器开启）" }, { status: 400 });
    const body = z.object({
      instruction: z.string().optional().default(""),
      style: z.string().optional(),
      polishTemplate: z.string().optional(),
      provider: z.string().optional()
    }).parse(await req.json());
    const client = resolveClientFor("polisher", body.provider);
    const ready = client.ready();
    if (!ready.ok) return NextResponse.json({ error: ready.reason }, { status: 400 });
    clearPendingAI(id, "polish");
    const result = await withJob(
      { kind: "polish", storyId: ch.story_id, chapterId: ch.id, label: `润色 · 第 ${ch.chapter_no} 章《${ch.title || "未命名"}》`, workflow: "polisher", model: client.model },
      (_update, signal) => polishChapter(client, id, body.instruction, body.style, signal, body.polishTemplate)
    );
    writePendingAI(id, "polish", result);
    return NextResponse.json(result);
  } catch (e) {
    const msg = (e as Error).message;
    const code = msg.includes("正在进行中") ? 409 : 500;
    return NextResponse.json({ error: msg }, { status: code });
  }
}
