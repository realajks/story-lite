import { NextRequest, NextResponse } from "next/server";
import { getStory } from "@/lib/services/story";
import { getChapter, getVolume } from "@/lib/services/outline";
import { getChapterContent } from "@/lib/services/content";
import {
  listStorylines, replaceChapterStorylinesProgress,
  type Storyline
} from "@/lib/services/storylines";
import { resolveClientFor, getFeatureMaxTokens } from "@/lib/services/settings";
import { stripHtml } from "@/lib/review/stats";

type Ctx = { params: Promise<{ storyId: string; chapterId: string }> };

/** 按正文归纳本章各故事线"发生了什么、推进到什么"（learner 模型；prose 覆盖细纲打底） */
export async function POST(_req: NextRequest, { params }: Ctx) {
  const { storyId, chapterId } = await params;
  if (!getStory(storyId)) return NextResponse.json({ error: "故事不存在" }, { status: 404 });
  const ch = getChapter(chapterId);
  if (!ch || ch.story_id !== storyId) return NextResponse.json({ error: "章节不存在" }, { status: 404 });
  const content = getChapterContent(chapterId);
  const html = content?.user_version || content?.ai_draft || "";
  const text = stripHtml(html).trim();
  if (!text) return NextResponse.json({ error: "本章还没有正文，先成章或写正文后再归纳故事线进度" }, { status: 400 });
  const lines = listStorylines(storyId);
  if (lines.length === 0) return NextResponse.json({ error: "本故事还没有故事线，先去「🧵 故事线」面板建线（主线至少一条）" }, { status: 400 });

  const client = resolveClientFor("polisher");
  const ready = client.ready();
  if (!ready.ok) return NextResponse.json({ error: ready.reason }, { status: 400 });

  const roster = lines.map((s) => `[${s.id}] ${s.name}（${s.kind}）${s.desc ? `：${s.desc}` : ""}${s.goal ? `｜目标：${s.goal}` : ""}`).join("\n");
  const focused = (ch.lines ?? []).filter((id) => lines.some((s) => s.id === id));
  const focusTxt = focused.length
    ? `\n章纲标注本章应推进的线：${focused.map((id) => lines.find((s) => s.id === id)?.name ?? id).join("、")}（请优先核对它们是否真的发生了，发生了必须记录）`
    : "";
  const vol = ch.volume_id ? getVolume(ch.volume_id) : null;

  try {
    const r = await client.chatJSON<{ progress?: { line_id?: string; summary?: string }[]; note?: string }>(
      [
        { role: "system", content: "你是小说剧情记录员。只做摘录归档，不改写、不评价。" },
        {
          role: "user",
          content: `以下是某小说「第 ${ch.chapter_no} 章」的正文。请按故事线摘录"本章这条线发生了什么、推进到了什么"。

本故事故事线清单（line_id 必须原样使用）：
${roster}${focusTxt}

要求：
1. 只记录正文里**实际发生**的线推进；正文没写到的线不要输出。
2. 每条被推进的线给 1 条摘要（≤60 字，只写事实：谁做了什么/关系或局势发生了什么变化/推进到什么阶段），不要抒情评价。
3. 若本章没有推进任何故事线（纯过渡/日常），progress 返回空数组即可。

本章正文：
${text.slice(0, 9000)}

只输出 JSON：{"progress":[{"line_id":"sl_a","summary":"…"}],"note":"一句话说明（可选）"}`
        }
      ],
      { temperature: 0.2, maxTokens: getFeatureMaxTokens("polisher") }
    );
    const entries = (Array.isArray(r?.progress) ? r.progress : [])
      .filter((p) => p && typeof p.line_id === "string" && p.line_id && lines.some((s) => s.id === p.line_id))
      .map((p) => ({ line_id: p.line_id as string, summary: (p.summary ?? "").trim() }))
      .filter((p) => p.summary);

    // 正文为准（写锁内）：先清本章全部旧记录（细纲打底 + 旧归纳），再写入本次 prose 结果
    const updated = await replaceChapterStorylinesProgress(storyId, chapterId, entries);
    const names = (entries.map((e) => lines.find((s) => s.id === e.line_id)?.name).filter(Boolean) as string[]).join("、");
    return NextResponse.json({ ok: true, updated, lines: names || "（无）", note: r?.note ?? "" });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}

/** 查询：本章各线进展（供前端展示当前状态；无正文归纳时返回细纲打底） */
export async function GET(_req: NextRequest, { params }: Ctx) {
  const { storyId, chapterId } = await params;
  const lines = listStorylines(storyId);
  const chapterEvents = lines
    .map((s: Storyline) => ({ line: { id: s.id, name: s.name, kind: s.kind }, event: s.events.find((e) => e.chapter_id === chapterId) ?? null }))
    .filter((x) => x.event);
  return NextResponse.json({ chapterEvents });
}
