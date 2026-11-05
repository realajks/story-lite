import { NextRequest, NextResponse } from "next/server";
import { clearChapterContent } from "@/lib/services/content";
import { removeChapterEvents } from "@/lib/services/characters";
import { removeChapterStorylineEventsMany } from "@/lib/services/storylines";
import { purgePendingForeshadowsOfChapter } from "@/lib/services/foreshadow";
import { getChapter, updateChapter } from "@/lib/services/outline";

type Ctx = { params: Promise<{ id: string }> };

/** 成章前清空正文：旧稿（含用户稿/AI 稿/分段）改名 .legacy-<ts> 留档，正文归空（重写语义） */
export async function POST(_req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  if (!getChapter(id)) return NextResponse.json({ error: "章节不存在" }, { status: 404 });
  try {
    const r = clearChapterContent(id);
    const ch = getChapter(id);
    if (ch) {
      try { removeChapterEvents(ch.story_id, id); } catch { /* 尽力而为 */ }
      try { removeChapterStorylineEventsMany(ch.story_id, [id]); } catch { /* 尽力而为 */ }
      try { purgePendingForeshadowsOfChapter(ch.story_id, id); } catch { /* 尽力而为 */ }
      try { updateChapter(id, { prose_summary: "", digested_at: 0 }); } catch { /* 尽力而为 */ }
    }
    return NextResponse.json({ ok: true, cleared: r.cleared });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
