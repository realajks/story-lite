import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { generateChapterDraftFromPlanStreamed } from "@/lib/review/writerPlan";
import { getChapter } from "@/lib/services/outline";
import { resolveClientFor, isWorkflowEnabled, isAiWritingEnabled } from "@/lib/services/settings";
import { withJob } from "@/lib/services/jobs";
import { runChapterValidation } from "@/lib/services/chapterCheck";

type Ctx = { params: Promise<{ id: string }> };

export async function POST(req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  try {
    const ch = getChapter(id);
    if (!ch) return NextResponse.json({ error: "章节不存在" }, { status: 404 });
    if (!isWorkflowEnabled("writer")) return NextResponse.json({ error: "工作流「writer」未启用（AI 设置 → 工作流编辑器开启）" }, { status: 400 });
    if (!isAiWritingEnabled()) return NextResponse.json({ error: "AI 成文未开启（设置页打开开关）" }, { status: 400 });
    const body = z.object({ instruction: z.string().optional().default(""), style: z.string().optional(), provider: z.string().optional() }).parse(await req.json());
    const client = resolveClientFor("writer", body.provider);
    const ready = client.ready();
    if (!ready.ok) return NextResponse.json({ error: ready.reason }, { status: 400 });
    const result = await withJob(
      { kind: "writer", storyId: ch.story_id, chapterId: ch.id, label: `成章 · 第 ${ch.chapter_no} 章《${ch.title || "未命名"}》`, workflow: "writer", model: client.model },
      (_update, signal) => generateChapterDraftFromPlanStreamed(client, id, { instruction: body.instruction, style: body.style, signal })
    );
    const validation = (() => {
      try {
        return runChapterValidation(id, { source: "write", round: 0 });
      } catch (e) {
        console.error("[writer:validation]", (e as Error).message);
        return null;
      }
    })();
    return NextResponse.json({ ...result, validation });
  } catch (e) {
    const msg = (e as Error).message;
    const code = msg.includes("正在进行中") ? 409 : 500;
    return NextResponse.json({ error: msg }, { status: code });
  }
}
