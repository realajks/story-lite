import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { loadParsedDesign } from "@/lib/services/designDoc";
import { startDesignImport, DEFAULT_DESIGN_OPTIONS, readImportReport } from "@/lib/services/designImport";
import { getStory } from "@/lib/services/story";
import { getVolumes } from "@/lib/services/outline";
import { resolveClientFor, isWorkflowEnabled } from "@/lib/services/settings";
import { startJob, endJob, updateJob } from "@/lib/services/jobs";
import { setLogJob, clearLogJob, setLogStory, clearLogStory } from "@/lib/services/aiLog";
import { createWorkRun, finishWorkRun, updateAutoRunFromJob } from "@/lib/services/workRuns";

/**
 * 应用设计稿导入：立即返回（后台继续跑）。
 * 进度：GET /api/jobs（kind=design_import）；结果：GET /api/design/status?storyId=
 */
export async function POST(req: NextRequest) {
  try {
    const body = z.object({
      storyId: z.string().min(1),
      token: z.string().min(1),
      replace: z.boolean().optional().default(false),
      options: z.object({
        aiCharacters: z.boolean().optional(),
        aiStorylines: z.boolean().optional(),
        aiAttributes: z.boolean().optional(),
        aiVolumeSynopsis: z.boolean().optional(),
        buildDetails: z.boolean().optional(),
        splitChapters: z.boolean().optional()
      }).optional()
    }).parse(await req.json());

    const story = getStory(body.storyId);
    if (!story) return NextResponse.json({ error: "故事不存在" }, { status: 404 });
    const doc = loadParsedDesign(body.token);
    if (!doc) return NextResponse.json({ error: "解析结果已过期，请重新上传解析" }, { status: 400 });

    const existing = getVolumes(body.storyId);
    if (existing.length && !body.replace) {
      return NextResponse.json({ error: `当前故事已有 ${existing.length} 卷；导入会清空现有卷章（旧目录自动留档）。请确认覆盖后再试。`, needReplace: true }, { status: 409 });
    }
    if (!isWorkflowEnabled("material")) return NextResponse.json({ error: "工作流「资料分析」未启用（AI 设置 → 工作流编辑器开启）" }, { status: 400 });
    const options = { ...DEFAULT_DESIGN_OPTIONS, ...(body.options ?? {}) };
    const client = resolveClientFor("material");
    const anyAi = options.aiCharacters || options.aiStorylines || options.aiAttributes || options.aiVolumeSynopsis || options.buildDetails || options.splitChapters;
    if (anyAi) {
      const ready = client.ready();
      if (!ready.ok) return NextResponse.json({ error: ready.reason ?? "资料分析模型未配置（如只想导入结构，请关闭全部 AI 选项）" }, { status: 400 });
    }

    const run = createWorkRun({
      kind: "design_import",
      label: "设计稿导入",
      storyId: body.storyId,
      model: client.model,
      workflow: "material",
      steps: [{ label: "设计稿导入", status: "running", model: client.model, workflow: "material" }]
    });
    let job;
    try {
      job = startJob({
        kind: "design_import",
        storyId: body.storyId,
        label: "设计稿导入：准备中…",
        workflow: "material",
        model: client.model,
        runId: run.id
      });
    } catch (e) {
      finishWorkRun(run.id, "failed", { error: (e as Error).message || "无法启动设计稿导入" });
      throw e;
    }

    setLogJob(job.id);
    setLogStory(body.storyId);
    startDesignImport({
      storyId: body.storyId,
      doc,
      options,
      materialClient: client,
      update: (patch) => {
        updateJob(job.id, patch);
        updateAutoRunFromJob(run.id, patch);
      }
    });
    // 后台 Promise 结束时清理任务；轮询到 report.status=done 也会清理（双保险）
    void (async () => {
      let rep = null as ReturnType<typeof readImportReport>;
      for (let i = 0; i < 60 * 90; i++) {
        await new Promise((r) => setTimeout(r, 1000));
        rep = readImportReport(body.storyId);
        if (rep && rep.status !== "running") break;
      }
      if (rep && rep.status === "failed") {
        finishWorkRun(run.id, "failed", { error: rep.error || "设计稿导入失败" });
      } else if (rep && rep.status === "done") {
        finishWorkRun(run.id, "done", {
          result: `卷 ${rep.counts.volumes} · 章 ${rep.counts.chapters} · 角色 ${rep.counts.characters} · 故事线 ${rep.counts.storylines}`
        });
      } else {
        finishWorkRun(run.id, "failed", { error: "设计稿导入超时，未收到完成报告" });
      }
      endJob(job.id);
      clearLogJob();
      clearLogStory();
    })();

    return NextResponse.json({ ok: true, jobId: job.id, options });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
}
