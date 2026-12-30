import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getChapter } from "@/lib/services/outline";
import { isWorkflowEnabled, resolveClientFor } from "@/lib/services/settings";
import { generateModifyProofread } from "@/lib/services/modifyProofread";

type Ctx = { params: Promise<{ id: string }> };

/**
 * 修改模式 · AI 深度校对。只检查当前编辑器文本并返回问题列表，不写正文。
 */
export async function POST(req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  try {
    const chapter = getChapter(id);
    if (!chapter) return NextResponse.json({ error: "章节不存在" }, { status: 404 });
    if (!isWorkflowEnabled("modify")) {
      return NextResponse.json({ error: "工作流「正文修改」未启用（AI 设置 → 正文修改）" }, { status: 400 });
    }
    const body = z.object({
      text: z.string().trim().min(1, "正文为空").max(50000, "正文过长，无法一次检查")
    }).parse(await req.json());
    const client = resolveClientFor("modify");
    const ready = client.ready();
    if (!ready.ok) return NextResponse.json({ error: ready.reason }, { status: 400 });

    const result = await generateModifyProofread(client, chapter, { text: body.text, signal: req.signal });
    return NextResponse.json(result);
  } catch (e) {
    const message = (e as Error).message || "AI 检查失败";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
