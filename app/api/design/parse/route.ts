import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { parseDesignMarkdown, saveParsedDesign } from "@/lib/services/designDoc";
import { parseDesignWithAI } from "@/lib/services/designParseAI";
import { resolveClientFor, isWorkflowEnabled } from "@/lib/services/settings";
import { uid } from "@/lib/db/index";

/**
 * 解析设计稿 → 预览 + token（只解析、不落库）。
 * - 默认先用规则解析（固定模板 / 短篇集模板，快且保真）；
 * - useAI=true 或规则解析失败时，用「资料分析」工作流做「任意格式」的结构提取。
 */
export async function POST(req: NextRequest) {
  try {
    const body = z.object({
      text: z.string().min(1),
      name: z.string().optional(),
      useAI: z.boolean().optional().default(false)
    }).parse(await req.json());
    if (body.text.length > 4_000_000) return NextResponse.json({ error: "文件过大（上限约 4MB 文本）" }, { status: 400 });

    let doc = null as ReturnType<typeof parseDesignMarkdown> | null;
    let parsedBy: "rules" | "ai" = "rules";
    let ruleError = "";
    // 保真优先：总是先跑规则解析（保留原文梗概全文）；规则失败才用 AI。
    // 旧参数 useAI 仍然接受，但不再跳过规则——AI 解析会把章梗概压缩成一句。
    try {
      doc = parseDesignMarkdown(body.text);
    } catch (e) {
      ruleError = (e as Error).message;
    }
    if (!doc) {
      if (!isWorkflowEnabled("material")) {
        return NextResponse.json({ error: `规则解析失败：${ruleError || "已要求 AI 解析"}；且工作流「资料分析」未启用，无法用 AI 解析` }, { status: 400 });
      }
      const client = resolveClientFor("material");
      const ready = client.ready();
      if (!ready.ok) return NextResponse.json({ error: `规则解析失败：${ruleError || "已要求 AI 解析"}；资料分析模型未配置（${ready.reason}）` }, { status: 400 });
      doc = await parseDesignWithAI(client, body.text);
      parsedBy = "ai";
    }

    const token = uid("dsg");
    saveParsedDesign(token, doc);

    const gaps: string[] = [];
    const totalChapters = doc.volumes.reduce((s, v) => s + v.chapters.length, 0);
    if (parsedBy === "ai") gaps.push("AI 结构提取：字段可能有遗漏，导入前请核对下方卷/章与标题（缺失项可之后手动补）");
    if (doc.mode === "collection") {
      gaps.unshift(`短篇集模式：${doc.volumes.length} 篇将各自成卷，导入时由 AI 把每篇拆成 3–6 章（可在导入选项关闭）`);
      if (!doc.volumes.some((v) => v.source?.cast)) gaps.push("未检测到「人物设定」块");
    } else if (doc.mode === "single") {
      gaps.push("单篇模式：只有整体梗概，导入时会拆成 3–6 章");
    } else {
      const allChs = doc.volumes.flatMap((v) => v.chapters);
      const noBeatCount = allChs.filter((c) => !c.beats.length).length;
      if (noBeatCount === allChs.length && noBeatCount > 0) {
        gaps.push("全文没有附录环节：章末细纲需导入后逐章生成（或批量生成）");
      } else if (noBeatCount > 0) {
        gaps.push(`有 ${noBeatCount} 章缺附录环节，导入后需补细纲`);
      }
      if (!doc.meta.core_characters) gaps.push("未检测到「核心人物」行");
      if (!doc.extras.some((e) => /人物弧光/.test(e.title))) gaps.push("未检测到人物弧光表");
      if (!doc.extras.some((e) => /意象/.test(e.title))) gaps.push("未检测到意象/伏笔表");
    }

    return NextResponse.json({
      token,
      mode: doc.mode ?? "volumes",
      parsed_by: parsedBy,
      rule_error: ruleError || undefined,
      name: body.name ?? "",
      title: doc.title,
      meta: doc.meta,
      totals: {
        volumes: doc.volumes.length,
        chapters: totalChapters,
        beats: doc.volumes.reduce((s, v) => s + v.chapters.reduce((x, c) => x + c.beats.length, 0), 0),
        extras: doc.extras.length
      },
      volumes: doc.volumes.map((v) => ({
        vol_no: v.vol_no,
        title: v.title,
        chapter_from: v.chapter_from,
        chapter_to: v.chapter_to,
        chapter_count: v.chapters.length,
        beats: v.chapters.reduce((s, c) => s + c.beats.length, 0),
        function_preview: v.function.slice(0, 120)
      })),
      gaps
    });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
}
