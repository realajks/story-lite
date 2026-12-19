import { NextRequest, NextResponse } from "next/server";
import { getChapter } from "@/lib/services/outline";
import { resolveClientFor, isWorkflowEnabled, getSettings } from "@/lib/services/settings";
import { runChapterDigest } from "@/lib/services/proseDigest";
import { purgePendingForeshadowsOfChapter } from "@/lib/services/foreshadow";
import { withJob } from "@/lib/services/jobs";

type Ctx = { params: Promise<{ id: string }> };

/**
 * 📋 定稿归纳：一次 AI 调用读本章正文 → 覆盖式更新四处统计
 * （章剧情摘要 / 人物经历 / 故事线事件 / 正文伏笔候选）。正文为唯一事实源。
 */
export async function POST(_req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  try {
    if (!isWorkflowEnabled("planner")) {
      return NextResponse.json({ error: "工作流「规划 / 定稿归纳」未启用（定稿归纳复用规划工作流的模型配置）" }, { status: 400 });
    }
    const ch = getChapter(id);
    if (!ch) return NextResponse.json({ error: "章节不存在" }, { status: 404 });
    if (getSettings().digestEnabled === false) {
      return NextResponse.json({ error: "定稿归纳已关闭（AI 设置里可重新开启；关闭不影响写作与规划）" }, { status: 400 });
    }
    const client = resolveClientFor("planner");
    const ready = client.ready();
    if (!ready.ok) return NextResponse.json({ error: ready.reason }, { status: 400 });
    // 定稿归纳会改写章摘要/人物经历/伏笔候选（复核与修订的输入）：
    // 登记为 polish 类同章互斥任务，顶部指示条可见、可中断，且复核/修订会等它完成，
    // 避免复核刚完成就因归纳改动了规划输入而立刻过期。
    const result = await withJob(
      {
        kind: "polish",
        action: "digest",
        storyId: ch.story_id,
        chapterId: ch.id,
        label: `定稿归纳 · 第 ${ch.chapter_no} 章《${ch.title || "未命名"}》`,
        workflow: "planner",
        model: client.model
      },
      (_update, signal) => runChapterDigest(client, id, { signal })
    );
    return NextResponse.json({ ok: true, result });
  } catch (e) {
    const message = (e as Error).message || "定稿归纳失败";
    return NextResponse.json({ error: message }, { status: message.includes("正在进行中") ? 409 : 500 });
  }
}
