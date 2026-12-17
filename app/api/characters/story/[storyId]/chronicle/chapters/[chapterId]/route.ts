import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getStory } from "@/lib/services/story";
import { getChapter, getVolume } from "@/lib/services/outline";
import { getChapterContent } from "@/lib/services/content";
import { listCharacters, setChapterEvents, removeChapterEvents, type ChapterEventEntry } from "@/lib/services/characters";
import { resolveClientFor, getFeatureMaxTokens } from "@/lib/services/settings";
import { stripHtml } from "@/lib/review/stats";

type Ctx = { params: Promise<{ storyId: string; chapterId: string }> };

/** 把正文里出现的非卡人物也带回来的辅助：仅名字命中才建档是另一功能，这里只提示 */
export async function POST(_req: NextRequest, { params }: Ctx) {
  const { storyId, chapterId } = await params;
  if (!getStory(storyId)) return NextResponse.json({ error: "故事不存在" }, { status: 404 });
  const ch = getChapter(chapterId);
  if (!ch || ch.story_id !== storyId) return NextResponse.json({ error: "章节不存在" }, { status: 404 });
  const content = getChapterContent(chapterId);
  const html = content?.user_version || content?.ai_draft || "";
  const text = stripHtml(html).trim();
  if (!text) return NextResponse.json({ error: "本章还没有正文，先成章或写正文后再更新人物经历" }, { status: 400 });
  const chars = listCharacters(storyId);
  if (chars.length === 0) return NextResponse.json({ error: "本故事还没有角色卡，先去「角色管理」建卡" }, { status: 400 });
  const client = resolveClientFor("polisher");
  const ready = client.ready();
  if (!ready.ok) return NextResponse.json({ error: ready.reason }, { status: 400 });

  const roster = chars.map((c) => `${c.name}（${c.role || "未定"}）`).join("、");
  try {
    const r = await client.chatJSON<{ events?: { name?: string; summaries?: string[] }[]; unknown_names?: string[] }>(
      [
        { role: "system", content: "你是小说剧情记录员。只做摘录归档，不改写、不评价。" },
        {
          role: "user",
          content: `以下是某小说「第 ${ch.chapter_no} 章」的正文。请按出场人物，摘录"这个人在本章经历了什么"：每人 1–4 条，每条一句话（≤80 字），只写事实（他做了什么/遭遇/决定/与他人互动），不要抒情与评价。\n\n本故事角色卡名单（人物名必须从里面取，取不到的名字放进 unknown_names）：\n${roster}\n\n本章正文：\n${text.slice(0, 9000)}\n\n只输出 JSON：{"events":[{"name":"角色卡上的姓名","summaries":["…","…"]}],"unknown_names":["正文出现但卡上没有的名字，最多5个"]}`
        }
      ],
      { temperature: 0.2, maxTokens: getFeatureMaxTokens("polisher") }
    );
    const entries: ChapterEventEntry[] = [];
    const unknown: string[] = [];
    for (const e of r?.events ?? []) {
      const nm = (e?.name ?? "").trim();
      if (!nm) continue;
      const sums = (Array.isArray(e?.summaries) ? e.summaries : []).filter((x) => typeof x === "string" && x.trim());
      if (sums.length) entries.push({ name: nm, summaries: sums });
    }
    for (const u of Array.isArray(r?.unknown_names) ? r.unknown_names : []) {
      if (typeof u === "string" && u.trim()) unknown.push(u.trim());
    }
    const vol = ch.volume_id ? getVolume(ch.volume_id) : null;
    const result = setChapterEvents(storyId, chapterId, {
      vol_no: vol?.vol_no ?? 0,
      chapter_no: ch.chapter_no,
      chapter_title: ch.title || ""
    }, entries);
    const mergedUnknown = [...new Set([...result.unknown, ...unknown])].slice(0, 8);
    return NextResponse.json({ ok: true, updated: result.updated, unknown: mergedUnknown });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}

/** 删除某章全部人物经历（重写/删章联动备用） */
export async function DELETE(_req: NextRequest, { params }: Ctx) {
  const { storyId, chapterId } = await params;
  const ch = getChapter(chapterId);
  if (!ch || ch.story_id !== storyId) return NextResponse.json({ error: "章节不存在" }, { status: 404 });
  const removed = removeChapterEvents(storyId, chapterId);
  return NextResponse.json({ ok: true, removed });
}
