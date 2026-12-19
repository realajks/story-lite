import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { startBatchChapterPipeline } from "@/lib/services/batchChapterPipeline";

/** 启动批量成章流水线：立即返回 runId/jobId，过程在顶部“工作过程”全屏弹窗查看。 */
export async function POST(req: NextRequest) {
  try {
    const body = z.object({
      storyId: z.string().min(1),
      volumeId: z.string().min(1),
      startChapterId: z.string().min(1),
      count: z.number().int().min(1).max(50),
      targetPlot: z.string().optional().default(""),
      specifiedPlot: z.string().optional().default(""),
      stopStage: z.enum(["outline", "storyboard", "prose", "audit"]).optional(),
      audit: z.boolean().optional().default(false),
      style: z.string().optional(),
      instruction: z.string().optional().default(""),
      userIntent: z.string().optional().default("")
    }).parse(await req.json());
    const started = startBatchChapterPipeline(body);
    return NextResponse.json({
      ok: true,
      runId: started.runId,
      jobId: started.jobId,
      stopStage: body.stopStage ?? (body.audit ? "audit" : "prose"),
      selection: {
        volume: { id: started.selection.volume.id, vol_no: started.selection.volume.vol_no, title: started.selection.volume.title },
        selected: started.selection.selected.map((c) => ({ id: c.id, chapter_no: c.chapter_no, title: c.title })),
        skippedLocked: started.selection.skippedLocked.map((c) => ({ id: c.id, chapter_no: c.chapter_no, title: c.title }))
      }
    });
  } catch (e) {
    const msg = (e as Error).message || "启动批量成章失败";
    return NextResponse.json({ error: msg }, { status: msg.includes("正在进行中") ? 409 : 400 });
  }
}
