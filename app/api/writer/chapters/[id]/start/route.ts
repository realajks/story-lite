import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getChapter } from "@/lib/services/outline";
import { resolveClientFor, isWorkflowEnabled, isAiWritingEnabled } from "@/lib/services/settings";
import { findConflict } from "@/lib/services/jobs";
import { startChapterWriteRun } from "@/lib/services/chapterWriteRun";
import { runWritingPreflight } from "@/lib/services/writingPreflight";
import { CHAPTER_LOCKED_MESSAGE } from "@/lib/services/content";

type Ctx = { params: Promise<{ id: string }> };

/**
 * 启动后台成章（立即返回 runId/jobId）。
 * 流式正文与思考链写入工作记录，由顶部“工作过程”全屏弹窗查看；
 * 任务不再绑定页面 SSE 连接，刷新/关闭页面后在服务端继续。
 */
export async function POST(req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  try {
    const ch = getChapter(id);
    if (!ch) return NextResponse.json({ error: "章节不存在" }, { status: 404 });
    if (ch.locked) return NextResponse.json({ error: CHAPTER_LOCKED_MESSAGE }, { status: 409 });
    if (!isWorkflowEnabled("writer")) return NextResponse.json({ error: "工作流「writer」未启用（AI 设置 → 工作流编辑器开启）" }, { status: 400 });
    if (!isAiWritingEnabled()) return NextResponse.json({ error: "AI 成文未开启（设置页打开开关）" }, { status: 400 });
    const body = z.object({
      instruction: z.string().optional().default(""),
      style: z.string().optional(),
      provider: z.string().optional(),
      pipeline: z.enum(["legacy", "plan"]).optional().default("plan")
    }).parse(await req.json().catch(() => ({})));
    const client = resolveClientFor("writer", body.provider);
    const ready = client.ready();
    if (!ready.ok) return NextResponse.json({ error: ready.reason }, { status: 400 });
    const preflight = runWritingPreflight(id);
    if (preflight.blocked) {
      return NextResponse.json({ error: `写前检查未通过：${preflight.blocking.map((x) => x.message).join("；")}`, preflight }, { status: 400 });
    }
    const conflict = findConflict({ kind: "writer", storyId: ch.story_id, chapterId: ch.id });
    if (conflict) {
      return NextResponse.json({ error: `「${conflict.label}」正在进行中，请等待任务完成后再成章。` }, { status: 409 });
    }
    const started = startChapterWriteRun(client, id, { style: body.style, instruction: body.instruction });
    return NextResponse.json({ ok: true, ...started });
  } catch (e) {
    const msg = (e as Error).message || "启动成章失败";
    return NextResponse.json({ error: msg }, { status: msg.includes("正在进行中") ? 409 : 500 });
  }
}
