import { NextRequest } from "next/server";
import { z } from "zod";
import { generateChapterDraftFromPlanStreamed } from "@/lib/review/writerPlan";
import { getChapter } from "@/lib/services/outline";
import { getChapterContent } from "@/lib/services/content";
import { clearChapterForRewrite } from "@/lib/services/chapterRewrite";
import { stripHtml } from "@/lib/review/stats";
import { resolveClientFor, isWorkflowEnabled, isAiWritingEnabled } from "@/lib/services/settings";
import { startJob, endJob, jobSignal, abortJob, type JobKind } from "@/lib/services/jobs";
import { runChapterValidation } from "@/lib/services/chapterCheck";
import { getPlotPoints } from "@/lib/services/detail";

type Ctx = { params: Promise<{ id: string }> };

/**
 * 按体检定向扩写（SSE，事件驱动管线专用）：
 * 先读取现有正文 → 清空留档（旧稿 .legacy）→ 按章纲/事件与扩写技法写作 → 自动体检。
 * 事件顺序与成章一致：begin → delta* → phase(mapping) → done / error。
 */
export async function POST(req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  try {
    const ch = getChapter(id);
    if (!ch) {
      return new Response(JSON.stringify({ error: "章节不存在" }), { status: 404, headers: { "Content-Type": "application/json" } });
    }
    if (!isWorkflowEnabled("expander")) {
      return new Response(JSON.stringify({ error: "工作流「扩写」未启用（AI 设置 → 工作流编辑器开启）" }), { status: 400, headers: { "Content-Type": "application/json" } });
    }
    if (!isAiWritingEnabled()) {
      return new Response(JSON.stringify({ error: "AI 成文未开启（设置页打开开关）" }), { status: 400, headers: { "Content-Type": "application/json" } });
    }
    if (!(getPlotPoints(id).length || (ch.plan && ch.plan.events?.length))) {
      return new Response(JSON.stringify({ error: "本章还没有细纲剧情点，暂不能按细纲扩写（先生成章节细纲）" }), { status: 400, headers: { "Content-Type": "application/json" } });
    }
    const content = getChapterContent(id);
    const raw = content?.user_version || content?.ai_draft || "";
    const existing = stripHtml(raw).trim();
    if (!existing) {
      return new Response(JSON.stringify({ error: "本章还没有正文，不能扩写" }), { status: 400, headers: { "Content-Type": "application/json" } });
    }

    const body = z.object({
      instruction: z.string().optional().default(""),
      style: z.string().optional(),
      provider: z.string().optional()
    }).parse(await req.json());
    const client = resolveClientFor("expander", body.provider);
    const ready = client.ready();
    if (!ready.ok) {
      return new Response(JSON.stringify({ error: ready.reason }), { status: 400, headers: { "Content-Type": "application/json" } });
    }
    const prevRound = ch.validation?.round ?? 0;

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
          const latest = getChapter(id);
          if (!latest) throw new Error("章节不存在");
          const job = startJob({
            kind: "writer" as JobKind,
            storyId: latest.story_id,
            chapterId: latest.id,
            label: `扩写 · 第 ${latest.chapter_no} 章《${latest.title || "未命名"}》`,
            workflow: "expander",
            model: client.model
          });
          jobId = job.id;
          const signal = jobSignal(job.id);
          // 客户端断开（关闭页面/取消请求）→ 取消本任务，避免白耗 token
          const onAbort = () => { try { abortJob(jobId as string); } catch { /* ignore */ } };
          req.signal.addEventListener("abort", onAbort, { once: true });
          send("begin", { jobId: jobId as string });
          // 现有稿已读入内存，清空留档后按体检结果全新生成
          clearChapterForRewrite(id);
          const result = await generateChapterDraftFromPlanStreamed(client, id, {
            style: body.style,
            instruction: body.instruction,
            signal,
            expand: { existing },
            onDelta: (delta) => send("delta", { text: delta }),
            onPhase: (phase) => send("phase", { phase }),
            onReason: (rd) => send("reason", { text: rd })
          });
          const validation = (() => {
            try {
              return runChapterValidation(id, { source: "expand", round: prevRound + 1 });
            } catch (e) {
              console.error("[expand:validation]", (e as Error).message);
              return null;
            }
          })();
          send("done", { ...result, validation });
        } catch (e) {
          const aborted = (e as Error).name === "AbortError" || Boolean(jobId && jobSignal(jobId)?.aborted);
          send("error", { message: aborted ? "已中断：用户取消了本次扩写" : (e as Error).message || "扩写失败", aborted });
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
