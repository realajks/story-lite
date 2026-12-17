import { NextRequest } from "next/server";
import { z } from "zod";
import { generateChapterDraftStreamed } from "@/lib/review/writer";
import { generateChapterDraftFromPlanStreamed } from "@/lib/review/writerPlan";
import { getChapter } from "@/lib/services/outline";
import { resolveClientFor, isWorkflowEnabled, isAiWritingEnabled } from "@/lib/services/settings";
import { startJob, endJob, jobSignal, abortJob, type JobKind } from "@/lib/services/jobs";
import { runChapterValidation } from "@/lib/services/chapterCheck";

type Ctx = { params: Promise<{ id: string }> };

/**
 * 流式成章（SSE）：正文逐字下发（event: delta），收尾自动按剧情点整理分段后
 * 发 event: done（携带与旧接口相同的 WriterResult），异常发 event: error。
 * 事件顺序：begin → delta* → phase(mapping) → done / error
 */
export async function POST(req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  try {
    if (!getChapter(id)) {
      return new Response(JSON.stringify({ error: "章节不存在" }), { status: 404, headers: { "Content-Type": "application/json" } });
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
      pipeline: z.enum(["legacy", "plan"]).optional().default("legacy")
    }).parse(await req.json());
    const client = resolveClientFor("writer", body.provider);
    const ready = client.ready();
    if (!ready.ok) {
      return new Response(JSON.stringify({ error: ready.reason }), { status: 400, headers: { "Content-Type": "application/json" } });
    }

    const enc = new TextEncoder();
    let jobId: string | null = null;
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
          // 登记任务（同章已有成章/规划任务在跑则抛错）；SSE 首帧前完成防重
          const job = startJob({
            kind: "writer" as JobKind,
            storyId: ch.story_id,
            chapterId: ch.id,
            label: `成章 · 第 ${ch.chapter_no} 章《${ch.title || "未命名"}》`,
            workflow: "writer",
            model: client.model
          });
          jobId = job.id;
          const signal = jobSignal(job.id);
          // 客户端断开（关闭页面/取消请求）→ 取消本任务，避免白耗 token
          const onAbort = () => { try { abortJob(jobId as string); } catch { /* ignore */ } };
          req.signal.addEventListener("abort", onAbort, { once: true });
          send("begin", { jobId: jobId as string });
          const result = body.pipeline === "plan"
            ? await generateChapterDraftFromPlanStreamed(client, id, {
                style: body.style,
                instruction: body.instruction,
                signal,
                onDelta: (delta) => send("delta", { text: delta }),
                onPhase: (phase) => send("phase", { phase }),
                onReason: (rd) => send("reason", { text: rd })
              })
            : await generateChapterDraftStreamed(
                client,
                id,
                body.instruction,
                body.style,
                (delta) => send("delta", { text: delta }),
                (phase) => send("phase", { phase }),
                (rd) => send("reason", { text: rd }),
                signal
              );
          // 成章完成后自动做一次体量体检（纯规则；失败不阻断已生成正文）
          const validation = (() => {
            try {
              return runChapterValidation(id, { source: "write", round: 0 });
            } catch (e) {
              console.error("[writer:validation]", (e as Error).message);
              return null;
            }
          })();
          send("done", { ...result, validation });
        } catch (e) {
          const aborted = (e as Error).name === "AbortError" || Boolean(jobId && jobSignal(jobId)?.aborted);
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
