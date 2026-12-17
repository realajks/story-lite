import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getStory, listQuestions } from "@/lib/services/story";
import { getVolumes, getVolume, getChapter } from "@/lib/services/outline";
import { openForeshadowLines } from "@/lib/services/foreshadow";
import { resolveClientFor, getFeatureMaxTokens } from "@/lib/services/settings";
import { readSkill } from "@/lib/skills/skills";

type Ctx = { params: Promise<{ storyId: string }> };
type Kind = "outline" | "volume" | "detail";

const LIMITS: Record<Kind, number> = { outline: 4, volume: 3, detail: 3 };
const KIND_LABEL: Record<Kind, string> = { outline: "整书卷/章大纲", volume: "本卷章节大纲", detail: "本章细纲" };

function buildContext(storyId: string, kind: Kind, volumeId?: string, chapterId?: string): string {
  const story = getStory(storyId);
  if (!story) return "（故事不存在）";
  const parts: string[] = [];
  parts.push(`题材：${story.genre || "未填"}；架构：${story.architecture ?? "volumes"}（全书字数不在故事层设定，卷/章层按需规划）`);
  if (story.core_idea) parts.push(`核心创意：${story.core_idea}`);
  if (story.ending) parts.push(`结局设定：${story.ending}`);
  if (story.story_brief) parts.push(`作者构想的剧情走向：${String(story.story_brief).slice(0, 400)}`);
  if (story.story_notes) parts.push(`设定与红线：${String(story.story_notes).slice(0, 400)}`);
  const qs = (listQuestions(storyId) || []).filter((q) => q.answered && q.answer);
  if (qs.length) parts.push(`先前引导提问已答：${qs.map((q) => `${q.question}→${q.answer}`).join("；").slice(0, 500)}`);
  const vols = getVolumes(storyId);
  if (kind === "outline") {
    parts.push(`当前结构：${vols.length} 卷${vols.length ? "；已确认卷：" + vols.map((v) => `${v.vol_no}卷《${v.title || "?"}》(${v.chapters.length}章)`).join("、").slice(0, 300) : "（尚无大纲）"}`);
  } else if (kind === "volume" && volumeId) {
    const v = getVolume(volumeId);
    if (v) parts.push(`本卷：第${v.vol_no}卷《${v.title || "未命名"}》；主题：${v.theme || "未填"}；总纲：${v.summary || "未填"}；现状 ${v.chapters.length} 章；本卷章节默认字数 ${v.chapter_word_target ?? 3000}`);
    const pv = vols.find((x) => x.vol_no === (v?.vol_no ?? 0) - 1);
    const nv = vols.find((x) => x.vol_no === (v?.vol_no ?? 0) + 1);
    if (pv) parts.push(`上一卷：第${pv.vol_no}卷《${pv.title}》：${pv.summary?.slice(0, 120) || ""}`);
    if (nv) parts.push(`下一卷：第${nv.vol_no}卷《${nv.title}》：${nv.summary?.slice(0, 120) || ""}`);
  } else if (kind === "detail" && chapterId) {
    const ch = getChapter(chapterId);
    if (ch) {
      const v = ch.volume_id ? getVolume(ch.volume_id) : null;
      parts.push(`本章：第${ch.chapter_no}章《${ch.title}》（${v ? `第${v.vol_no}卷·` : ""}目标${ch.word_target}字）`);
      if (ch.summary) parts.push(`本章概要：${ch.summary.slice(0, 200)}`);
      if (ch.attributes?.length) parts.push(`本章属性：${ch.attributes.join("、")}`);
    }
  }
  const fs = openForeshadowLines(storyId, 6);
  if (fs && !fs.includes("（暂无）")) parts.push(`未收伏笔（待回收）：${fs.slice(0, 400)}`);
  return parts.join("\n");
}

export async function POST(req: NextRequest, { params }: Ctx) {
  const { storyId } = await params;
  const body = z.object({
    kind: z.enum(["outline", "volume", "detail"]),
    volumeId: z.string().optional(),
    chapterId: z.string().optional(),
    asked: z.number().int().min(0).default(0),
    transcript: z.array(z.object({ role: z.enum(["ai", "user"]), text: z.string() })).default([])
  }).parse(await req.json());
  if (!getStory(storyId)) return NextResponse.json({ error: "故事不存在" }, { status: 404 });
  const client = resolveClientFor("planner");
  const ready = client.ready();
  if (!ready.ok) return NextResponse.json({ error: ready.reason }, { status: 400 });
  if (body.asked >= LIMITS[body.kind]) return NextResponse.json({ done: true, context_summary: buildContext(storyId, body.kind, body.volumeId, body.chapterId) });

  const contextSummary = buildContext(storyId, body.kind, body.volumeId, body.chapterId);
  const history = body.transcript.map((t) => `${t.role === "ai" ? "AI" : "用户"}：${t.text}`).join("\n");
  const first = body.asked === 0;
  const need = body.kind === "volume"
    ? "本卷核心冲突（谁与谁、因何而起、要解决什么）、卷内起合（从什么状态开始、卷末达到什么结果）、本卷高潮/转折事件、给下一卷的钩子"
    : body.kind === "detail"
      ? "本章要推进的情节、本章内部的小起伏与爆点、章末钩子"
      : "全书核心创意与独特卖点、主角的根本目标与最大阻碍、结局方向、分卷结构想法";
  const instruction = first
    ? body.kind === "volume"
      ? `这是第一问：本卷将生成完整章纲（一卷即一个完整的起承转合故事）。先提一个【开放式】问题，邀请作者说出他脑中已有的本卷故事轮廓：本卷核心冲突、从哪里开始、卷末要走到哪、心里有没有预想的高潮。不要替他决定，但可以在问题里提示这些维度，引导他把已想到的说出来。注意：不要问"副线/配角要起什么作用"这类执行层细节——作者大概率还没想，那是你拿到主要人物档案后自行设计的职责。`
      : `这是第一问：必须提一个【开放式】问题，邀请作者先说出他对要生成内容的真实想法（不要替他决定）。可提示关注维度：${need}。`
    : `这是追问：根据作者上一回答与上下文，判断这些关键维度里还缺哪个：${need}。若上一回答已覆盖某维度就不要重复问。可开放式提问，也可给选择题（含3-5个选项，选项即你的建议方向，让作者选或改）。问题应聚焦、具体，一次只问最关键的一个缺口。不要问"副线/配角怎么安排"这类可由你依据人物档案自行设计的执行层细节。`;
  const system = "你是小说创作协作引导师。你的职责是帮作者把想法说清楚，而不是替他创作。措辞温和、问题可执行。重要：不要用固定套路模板替作者编故事，作者没说的方向不要替他预设成结论；你可以给出选择题选项作为建议（供他选或改），但要避免把作者的想法偷换成你的套路。执行层细节（副线/配角在卷内的具体作用、某章怎么展开等）作者没提就不要追问，留到你拿档案后自行设计。";
  const userPrompt = `上下文（AI 已了解的现状）：\n${buildContext(storyId, body.kind, body.volumeId, body.chapterId)}\n\n目标内容：${KIND_LABEL[body.kind]}\n\n${history ? "已有对话：\n" + history + "\n\n" : ""}${instruction}\n\n只输出 JSON：{"question":"…","type":"open" 或 "choice","choices":["…"]（open 时为空数组）}`;

  try {
    const r = await client.chatJSON<{ question: string; type: "open" | "choice"; choices?: string[] }>(
      [
        { role: "system", content: `${readSkill("planner")}\n\n${system}` },
        { role: "user", content: userPrompt }
      ],
      { temperature: 0.3, maxTokens: getFeatureMaxTokens("planner") }
    );
    return NextResponse.json({
      done: false,
      context_summary: contextSummary,
      question: {
        id: `q${body.asked + 1}`,
        type: r.type === "choice" ? "choice" : "open",
        question: r.question || "你对这部分内容有什么想法？",
        choices: Array.isArray(r.choices) ? r.choices.slice(0, 6) : []
      }
    });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
