import { NextRequest, NextResponse } from "next/server";
import { getChapter } from "@/lib/services/outline";
import { resolveClientFor, isWorkflowEnabled, getSettings } from "@/lib/services/settings";
import { runChapterDigest } from "@/lib/services/proseDigest";
import { purgePendingForeshadowsOfChapter } from "@/lib/services/foreshadow";

type Ctx = { params: Promise<{ id: string }> };

/**
 * 📋 定稿归纳：一次 AI 调用读本章正文 → 覆盖式更新四处统计
 * （章剧情摘要 / 人物经历 / 故事线事件 / 正文伏笔候选）。正文为唯一事实源。
 */
export async function POST(_req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  try {
    if (!isWorkflowEnabled("learner")) {
      return NextResponse.json({ error: "工作流「风格学习」未启用（定稿归纳复用该工作流的模型配置）" }, { status: 400 });
    }
    const ch = getChapter(id);
    if (!ch) return NextResponse.json({ error: "章节不存在" }, { status: 404 });
    if (getSettings().digestEnabled === false) {
      return NextResponse.json({ error: "定稿归纳已关闭（AI 设置里可重新开启；关闭不影响写作与规划）" }, { status: 400 });
    }
    const client = resolveClientFor("learner");
    const ready = client.ready();
    if (!ready.ok) return NextResponse.json({ error: ready.reason }, { status: 400 });
    const result = await runChapterDigest(client, id);
    return NextResponse.json({ ok: true, result });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
