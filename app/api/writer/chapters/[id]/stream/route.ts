import { NextRequest } from "next/server";
import { z } from "zod";
import { generateChapterDraftFromPlanStreamed } from "@/lib/review/writerPlan";
import { getChapter } from "@/lib/services/outline";
import { CHAPTER_LOCKED_MESSAGE } from "@/lib/services/content";
import { resolveClientFor, isWorkflowEnabled, isAiWritingEnabled } from "@/lib/services/settings";
import { startJob, endJob, jobSignal, abortJob, type JobKind } from "@/lib/services/jobs";
import { runWritingPreflight } from "@/lib/services/writingPreflight";
import { appendWorkLog, createWorkRun, finishWorkRun, finishWorkStep } from "@/lib/services/workRuns";

type Ctx = { params: Promise<{ id: string }> };

/**
 * 流式成章（SSE）：正文逐字下发（event: delta），收尾自动按剧情点整理分段后
 * 发 event: done（携带与旧接口相同的 WriterResult），异常发 event: error。
 * 事件顺序：begin → delta* → phase(mapping) → done / error
 */
export async function POST(req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  try {
    const chapter = getChapter(id);
    if (!chapter) {
      return new Response(JSON.stringify({ error: "章节不存在" }), { status: 404, headers: { "Content-Type": "application/json" } });
    }
    if (chapter.locked) {
      return new Response(JSON.stringify({ error: CHAPTER_LOCKED_MESSAGE }), { status: 409, headers: { "Content-Type": "application/json" } });
    }
    if (!isWorkflowEnabled("writer")) {
      return new Response(JSON.stringify({ error: "工作流「writer」未启用（AI 设置 → 工作流编辑器开启）" }), { status: 400, headers: { "Content-Type": "application/json" } });
    }
    if (!isAiWritingEnabled()) {
      return new Response(JSON.stringify({ error: "AI 成文未开启（设置页打开开关）" }), { status: 400, headers: { "Content-Type": "application/json" } });
    }
    const body = z.object({
      instruction: z.string().optional().default(""),
      style: z.string().optional(),
      provider: z.string().optional(),
      /** 兼容旧客户端；现已统一到计划管线（legacy 也被映射到统一上下文） */
      pipeline: z.enum(["legacy", "plan"]).optional().default("plan")
    }).parse(await req.json());
    const client = resolveClientFor("writer", body.provider);
    const ready = client.ready();
    if (!ready.ok) {
      return new Response(JSON.stringify({ error: ready.reason }), { status: 400, headers: { "Content-Type": "application/json" } });
    }
    const preflight = runWritingPreflight(id);
    if (preflight.blocked) {
      return new Response(JSON.stringify({ error: `写前检查未通过：${preflight.blocking.map((x) => x.message).join("；")}`, preflight }), { status: 400, headers: { "Content-Type": "application/json" } });
    }

    const enc = new TextEncoder();
    let jobId: string | null = null;
    let workRunId = "";
    let workStepId = "";
    let workFinalized = false;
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
          const ch = getChapter(id);
          if (!ch) throw new Error("章节不存在");
          // 保留旧流式接口的兼容性，但同样登记进工作过程中心
          const run = createWorkRun({
            kind: "writer",
            label: `成章 · 第 ${ch.chapter_no} 章《${ch.title || "未命名"}》`,
            storyId: ch.story_id,
            chapterId: ch.id,
            workflow: "writer",
            model: client.model,
            managed: true,
            steps: [{ label: "生成正文", status: "running" }]
          });
          workRunId = run.id;
          workStepId = run.steps[0].id;
          // 登记任务（同章已有成章/规划任务在跑则抛错）；SSE 首帧前完成防重
          const job = startJob({
            kind: "writer" as JobKind,
            storyId: ch.story_id,
            chapterId: ch.id,
            label: `成章 · 第 ${ch.chapter_no} 章《${ch.title || "未命名"}》`,
            workflow: "writer",
            model: client.model,
            runId: run.id
          });
          jobId = job.id;
          const signal = jobSignal(job.id);
          // 客户端断开（关闭页面/取消请求）→ 取消本任务，避免白耗 token
          const onAbort = () => { try { abortJob(jobId as string); } catch { /* ignore */ } };
          req.signal.addEventListener("abort", onAbort, { once: true });
          send("begin", { jobId: jobId as string });
          const result = await generateChapterDraftFromPlanStreamed(client, id, {
            style: body.style,
            instruction: body.instruction,
            signal,
            onDelta: (delta) => { appendWorkLog(run.id, workStepId, "prose", delta); send("delta", { text: delta }); },
            onPhase: (phase) => { if (phase === "mapping") appendWorkLog(run.id, workStepId, "info", "正文生成完成，正在按剧情点整理分段"); send("phase", { phase }); },
            onReason: (rd) => { appendWorkLog(run.id, workStepId, "reasoning", rd); send("reason", { text: rd }); }
          });
          finishWorkStep(run.id, workStepId, "done", { result: `约 ${result.word_count} 字${result.warnings.length ? ` · ${result.warnings.length} 条提醒` : ""}` });
          finishWorkRun(run.id, "done", { result: `完成 · ${result.word_count} 字` });
          workFinalized = true;
          send("done", result);
        } catch (e) {
          const aborted = (e as Error).name === "AbortError" || Boolean(jobId && jobSignal(jobId)?.aborted);
          if (workRunId && !workFinalized) {
            const msg = aborted ? "已中断：用户取消了本次生成" : (e as Error).message || "生成失败";
            finishWorkStep(workRunId, workStepId, aborted ? "cancelled" : "failed", { error: msg });
            finishWorkRun(workRunId, aborted ? "cancelled" : "failed", { error: msg });
            workFinalized = true;
          }
          send("error", { message: aborted ? "已中断：用户取消了本次生成" : (e as Error).message || "生成失败", aborted });
        } finally {
          if (jobId) endJob(jobId);
          try {
            controller.close();
          } catch {
            /* ignore */
          }
        }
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
    return new Response(JSON.stringify({ error: (e as Error).message }), { status: 500, headers: { "Content-Type": "application/json" } });
  }
}
