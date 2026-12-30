import { NextRequest, NextResponse } from "next/server";
import { getChapter } from "@/lib/services/outline";
import { getStoryboard, reanalyzeStoryboard } from "@/lib/services/storyboard";
import { resolveClientFor, isWorkflowEnabled } from "@/lib/services/settings";
import { withJob } from "@/lib/services/jobs";

type Ctx = { params: Promise<{ id: string }> };

/**
 * 重头戏位置调整后的全章校准：
 * 保留当前镜头结构/ID 与作者选定的主/副重头戏，重新分析并改写全部分镜元素。
 */
export async function POST(_req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  try {
    const ch = getChapter(id);
    if (!ch) return NextResponse.json({ error: "章节不存在" }, { status: 404 });
    const current = getStoryboard(id);
    if (!current) {
      return NextResponse.json({ error: "本章还没有分镜细纲，无法全章校准" }, { status: 400 });
    }
    const mainCount = current.shots.filter((s) => s.highlight_role === "main").length;
    if (mainCount !== 1) {
      return NextResponse.json({ error: `全章校准需要恰好 1 个主重头戏，当前为 ${mainCount} 个` }, { status: 400 });
    }
    if (!isWorkflowEnabled("chapterOutline")) {
      return NextResponse.json({ error: "工作流「章纲 / 细纲」未启用（AI 设置 → 工作流编辑器开启）" }, { status: 400 });
    }
    const client = resolveClientFor("chapterOutline");
    const ready = client.ready();
    if (!ready.ok) return NextResponse.json({ error: ready.reason }, { status: 400 });

    const result = await withJob(
      {
        kind: "storyboard",
        storyId: ch.story_id,
        chapterId: ch.id,
        label: `按重头戏全章校准第 ${ch.chapter_no} 章《${ch.title || "未命名"}》`,
        workflow: "chapterOutline",
        model: client.model
      },
      (_update, signal) => reanalyzeStoryboard(client, id, { signal })
    );
    return NextResponse.json({ storyboard: result.storyboard, warnings: result.warnings });
  } catch (e) {
    const msg = (e as Error).message;
    const code = msg.includes("正在进行中") ? 409 : 500;
    return NextResponse.json({ error: msg }, { status: code });
  }
}
