import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { batchWriteChapters } from "@/lib/services/batchWriter";
import { getChapter } from "@/lib/services/outline";
import { resolveClientFor, isWorkflowEnabled, isAiWritingEnabled } from "@/lib/services/settings";
import { withJob, clearBatchCancel } from "@/lib/services/jobs";

/**
 * 批量生成章节正文：从起始章开始，按卷→章顺序串行生成 N 章。
 * 进度通过任务注册表（GET /api/jobs）暴露，顶部指示条实时显示「正在生成第 X 章正文（i/N）」。
 * 请求会等到整批结束才返回（含每章结果与失败原因）；中途关闭页面不影响服务端继续写。
 * 想停：POST /api/writer/batch/cancel（当前章写完后停止）。
 */
export async function POST(req: NextRequest) {
  try {
    const body = z.object({
      storyId: z.string().min(1),
      startChapterId: z.string().min(1),
      count: z.number().int().min(1).max(50).default(3),
      instruction: z.string().optional().default(""),
      provider: z.string().optional(),
      style: z.string().optional(),
      skipExisting: z.boolean().optional().default(true),
      withDetail: z.boolean().optional().default(true)
    }).parse(await req.json());

    if (!isWorkflowEnabled("writer")) return NextResponse.json({ error: "工作流「成章」未启用（AI 设置 → 工作流编辑器开启）" }, { status: 400 });
    if (!isAiWritingEnabled()) return NextResponse.json({ error: "AI 成文未开启（设置页打开开关）" }, { status: 400 });

    const start = getChapter(body.startChapterId);
    if (!start) return NextResponse.json({ error: "起始章节不存在" }, { status: 404 });
    if (start.story_id !== body.storyId) return NextResponse.json({ error: "起始章节不属于该故事" }, { status: 400 });

    const client = resolveClientFor("writer", body.provider);
    const ready = client.ready();
    if (!ready.ok) return NextResponse.json({ error: ready.reason }, { status: 400 });

    clearBatchCancel(body.storyId); // 清掉上次残留的停止标记
    try {
      const result = await withJob(
        {
          kind: "batch_writer",
          storyId: body.storyId,
          label: `批量生成正文（共 ${body.count} 章）`,
          workflow: "writer",
          model: client.model
        },
        (update, signal) => batchWriteChapters(client, {
          storyId: body.storyId,
          startChapterId: body.startChapterId,
          count: body.count,
          instruction: body.instruction,
          style: body.style,
          skipExisting: body.skipExisting,
          withDetail: body.withDetail,
          signal,
          onProgress: ({ current, total, chapter }) => update({
            label: `正在生成第 ${chapter.chapter_no} 章正文《${chapter.title || "未命名"}》`,
            progress: { current, total, chapterNo: chapter.chapter_no, chapterTitle: chapter.title }
          })
        })
      );
      return NextResponse.json({ result });
    } finally {
      clearBatchCancel(body.storyId);
    }
  } catch (e) {
    const msg = (e as Error).message || "批量生成失败";
    const code = msg.includes("正在进行中") ? 409 : 500;
    return NextResponse.json({ error: msg }, { status: code });
  }
}
