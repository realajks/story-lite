import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { suggestCharacters, suggestCharactersFromText } from "@/lib/services/characters";
import { getChapters } from "@/lib/services/outline";
import { getChapterContent } from "@/lib/services/content";
import { resolveClientFor } from "@/lib/services/settings";

type Ctx = { params: Promise<{ storyId: string }> };

/** 最近最多 3 章有正文的章节文本 */
function recentChapterTexts(storyId: string, limit = 3) {
  // 从最新章节往回找：跳过还没写正文的章，取最近「有正文」的 limit 章（不足取全部）
  // getChapters 已按卷序（卷1→卷2）+ 卷内章序返回 = 全书阅读顺序；卷内编号下勿再按 chapter_no 全书重排（会乱序）
  const chapters = getChapters(storyId).filter((c) => c);
  const out: { chapter_no: number; title: string; text: string }[] = [];
  for (let i = chapters.length - 1; i >= 0 && out.length < limit; i--) {
    const ch = chapters[i];
    const content = getChapterContent(ch.id);
    const html = content?.user_version || content?.ai_draft || "";
    const text = html.replace(/<[^>]+>/g, " ").trim();
    if (text) out.unshift({ chapter_no: ch.chapter_no, title: ch.title || "", text });
  }
  return out;
}

/**
 * AI 建议角色（双模式）：
 * - 有已写正文 → 解析最近 3 章（不足取全部）里的未建档新人物，返回候选卡 + 疑似同人；
 * - 无正文 → 退回旧版按故事设定生成。
 */
export async function POST(req: NextRequest, { params }: Ctx) {
  const { storyId } = await params;
  try {
    const body = z.object({ count: z.number().int().min(1).max(10).optional().default(4) }).parse(await req.json());
    const client = resolveClientFor("planner");
    const ready = client.ready();
    if (!ready.ok) return NextResponse.json({ error: ready.reason }, { status: 400 });

    const texts = recentChapterTexts(storyId);
    if (!texts.length) {
      const characters = await suggestCharacters(client, storyId, body.count);
      return NextResponse.json({ mode: "by_design", characters });
    }
    const r = await suggestCharactersFromText(client, storyId, texts);
    const characters = r.candidates.map((c, i) => ({
      id: `sug${i}`,
      name: c.name,
      role: c.role,
      profile: c.profile,
      relations: "",
      relations_list: c.relations_list, // {name,note}：加入时解析为卡 id
      notes: c.notes,
      source: "from_text"
    }));
    return NextResponse.json({
      mode: "from_text",
      window: r.window,
      characters,
      suspects: r.suspects,
      skipped: r.skipped
    });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
