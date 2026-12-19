import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { suggestCharacters, type SuggestResult } from "@/lib/services/characters";
import { resolveClientFor, isWorkflowEnabled } from "@/lib/services/settings";
import { withJob, type JobKind } from "@/lib/services/jobs";
import { getStory } from "@/lib/services/story";
import { clearStoryPendingAI, readStoryPendingAI, writeStoryPendingAI } from "@/lib/services/pendingAI";

type Ctx = { params: Promise<{ storyId: string }> };

/** 读取后台生成完但用户切页/刷新后尚未处理的角色建议 */
export async function GET(_req: NextRequest, { params }: Ctx) {
  const { storyId } = await params;
  if (!getStory(storyId)) return NextResponse.json({ error: "故事不存在" }, { status: 404 });
  try {
    return NextResponse.json({ result: readStoryPendingAI(storyId, "character_suggest") });
  } catch {
    return NextResponse.json({ error: "读取待处理角色建议失败" }, { status: 500 });
  }
}

/** 忽略/清除待处理的角色建议 */
export async function DELETE(_req: NextRequest, { params }: Ctx) {
  const { storyId } = await params;
  if (!getStory(storyId)) return NextResponse.json({ error: "故事不存在" }, { status: 404 });
  try {
    clearStoryPendingAI(storyId, "character_suggest");
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ error: "清除待处理角色建议失败" }, { status: 500 });
  }
}

/**
 * AI 建议角色（规划层）：从「剧情概述 + 卷纲」设计角色（不读正文）。
 * - 输入：故事剧情概述/story_brief、设定与红线、各卷卷名/卷主题/卷总纲/关键节点、
 *   故事线、已建档角色名单（避免重复、补空缺）。
 * - 输出：候选角色卡（不落库；前端点卡片才真正创建）。
 * - 走规划工作流（planner）；任务登记为 character_suggest，可用顶部「中断」取消。
 */
export async function POST(req: NextRequest, { params }: Ctx) {
  const { storyId } = await params;
  try {
    if (!getStory(storyId)) return NextResponse.json({ error: "故事不存在" }, { status: 404 });
    if (!isWorkflowEnabled("planner")) {
      return NextResponse.json({ error: "工作流「规划」未启用（AI 设置 → 工作流编辑器开启）" }, { status: 400 });
    }
    const body = z.object({ count: z.number().int().min(1).max(10).optional().default(4) }).parse(await req.json());
    const client = resolveClientFor("planner");
    const ready = client.ready();
    if (!ready.ok) return NextResponse.json({ error: ready.reason }, { status: 400 });
    clearStoryPendingAI(storyId, "character_suggest");

    const result = await withJob(
      {
        kind: "character_suggest" as JobKind,
        storyId,
        label: "AI 建议角色（按剧情概述与卷纲）",
        workflow: "planner",
        model: client.model
      },
      (_update, signal) => suggestCharacters(client, storyId, body.count, { signal })
    );
    const characters = result.characters;
    const out = characters.map((c, i) => ({
      id: `sug${i}`,
      name: c.name,
      role: c.role,
      profile: c.profile,
      relations: "",
      relations_list: c.relations_list, // {name,note}：加入时解析为卡 id
      notes: c.notes,
      dna: c.dna,
      source: "by_design"
    }));
    const payload = { mode: "by_design", characters: out, suspects: (result as SuggestResult).suspects ?? [] };
    writeStoryPendingAI(storyId, "character_suggest", payload);
    return NextResponse.json(payload);
  } catch (e) {
    const msg = (e as Error).message;
    const code = msg.includes("正在进行中") ? 409 : msg.includes("已中断") ? 499 : 500;
    return NextResponse.json({ error: msg }, { status: code });
  }
}
