import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getChapter } from "@/lib/services/outline";
import { isWorkflowEnabled, resolveClientFor } from "@/lib/services/settings";
import { abortJob, endJob, jobSignal, startJob } from "@/lib/services/jobs";
import { CHAPTER_LOCKED_MESSAGE } from "@/lib/services/content";
import { generateModifyInsertion } from "@/lib/services/modifyInsert";
import {
  appendWorkLog,
  createWorkRun,
  finishWorkRun,
  finishWorkStep
} from "@/lib/services/workRuns";

type Ctx = { params: Promise<{ id: string }> };

/**
 * 修改模式 · AI 插入一段剧情（SSE）。
 * 只生成预览文本，不写正文；用户在前端确认后由现有正文保存接口落盘。
 */
export async function POST(req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  let runId = "";
  let stepId = "";
  let jobId = "";
  let workFinalized = false;
  try {
    const ch = getChapter(id);
    if (!ch) return NextResponse.json({ error: "章节不存在" }, { status: 404 });
    if (ch.locked) {
      return NextResponse.json({ error: CHAPTER_LOCKED_MESSAGE }, { status: 409 });
    }
    if (!isWorkflowEnabled("modify")) {
      return NextResponse.json({ error: "工作流「正文修改」未启用（AI 设置 → 正文修改）" }, { status: 400 });
    }
    const body = z.object({
      idea: z.string().trim().min(1).max(3000),
      before: z.string().max(20000).optional().default(""),
      after: z.string().max(20000).optional().default(""),
      length: z.enum(["auto", "short", "medium", "long"]).optional().default("auto")
    }).parse(await req.json());
    const client = resolveClientFor("modify");
    const ready = client.ready();
    if (!ready.ok) return NextResponse.json({ error: ready.reason }, { status: 400 });

    const run = createWorkRun({
      kind: "insert",
      action: "insert",
      label: `AI 插入 · 第 ${ch.chapter_no} 章《${ch.title || "未命名"}》`,
      storyId: ch.story_id,
      chapterId: ch.id,
      workflow: "modify",
      model: client.model,
      managed: true,
      steps: [{ label: "生成插入段落", status: "running" }]
    });
    runId = run.id;
    stepId = run.steps[0].id;
    try {
      const job = startJob({
        kind: "insert",
        action: "insert",
        storyId: ch.story_id,
        chapterId: ch.id,
        label: `AI 插入 · 第 ${ch.chapter_no} 章《${ch.title || "未命名"}》`,
        workflow: "modify",
        model: client.model,
        runId: run.id
      });
      jobId = job.id;
    } catch (e) {
      finishWorkRun(run.id, "failed", { error: (e as Error).message || "无法启动插入任务" });
      workFinalized = true;
      throw e;
    }
    const signal = jobSignal(jobId);
    const onAbort = () => { try { abortJob(jobId); } catch { /* ignore */ } };
    req.signal.addEventListener("abort", onAbort, { once: true });

    const enc = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const send = (event: string, data: unknown) => {
          try {
            controller.enqueue(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
          } catch {
            /* 客户端已断开 */
          }
        };
        try {
          const result = await generateModifyInsertion(client, ch.id, {
            idea: body.idea,
            before: body.before,
            after: body.after,
            length: body.length,
            signal,
            onDelta: (text) => {
              appendWorkLog(run.id, stepId, "prose", text);
              send("delta", { text });
            }
          });
          finishWorkStep(run.id, stepId, "done", { result: `约 ${result.text.length} 字` });
          finishWorkRun(run.id, "done", { result: `已生成插入段落 · 约 ${result.text.length} 字` });
          workFinalized = true;
          send("done", { text: result.text });
        } catch (e) {
          const aborted = (e as Error).name === "AbortError" || Boolean(signal?.aborted);
          if (!workFinalized) {
            const msg = aborted ? "已停止：用户取消了本次插入" : (e as Error).message || "生成失败";
            finishWorkStep(run.id, stepId, aborted ? "cancelled" : "failed", { error: msg });
            finishWorkRun(run.id, aborted ? "cancelled" : "failed", { error: msg });
            workFinalized = true;
          }
          send("error", { message: aborted ? "已停止" : (e as Error).message || "生成失败", aborted });
        } finally {
          endJob(jobId);
          try { controller.close(); } catch { /* ignore */ }
        }
      },
      cancel() {
        try { abortJob(jobId); } catch { /* ignore */ }
      }
    });
    return new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no"
      }
    });
  } catch (e) {
    if (jobId) endJob(jobId);
    if (runId && !workFinalized) {
      const msg = (e as Error).message || "生成失败";
      finishWorkRun(runId, "failed", { error: msg });
    }
    const msg = (e as Error).message || "生成失败";
    return NextResponse.json({ error: msg }, { status: msg.includes("正在进行中") ? 409 : 400 });
  }
}
