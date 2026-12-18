import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getChapter, getVolumes } from "@/lib/services/outline";
import { getChapterContent } from "@/lib/services/content";
import { runWritingPreflight } from "@/lib/services/writingPreflight";

/**
 * 批量成章前的只读写前检查：返回本次实际会生成的章节及各自 blocking/warnings。
 * 不调用 AI、不改数据、不清空正文。
 */
export async function POST(req: NextRequest) {
  try {
    const body = z.object({
      storyId: z.string().min(1),
      startChapterId: z.string().min(1),
      count: z.number().int().min(1).max(50).default(3),
      skipExisting: z.boolean().optional().default(true)
    }).parse(await req.json());

    const ordered = getVolumes(body.storyId).flatMap((v) =>
      v.chapters.map((ch) => ({ ch, volume_no: v.vol_no }))
    );
    if (!ordered.length) return NextResponse.json({ error: "故事还没有章节" }, { status: 400 });
    const startIdx = ordered.findIndex((x) => x.ch.id === body.startChapterId);
    if (startIdx < 0) return NextResponse.json({ error: "起始章节不存在" }, { status: 404 });

    const selected: { chapter_id: string; volume_no: number; chapter_no: number; title: string; source: string; blocked: boolean; blocking: { code: string; field: string; message: string }[]; warnings: { code: string; field: string; message: string }[] }[] = [];
    let i = startIdx;
    while (i < ordered.length && selected.length < body.count) {
      const { ch: raw, volume_no } = ordered[i++];
      const ch = getChapter(raw.id) ?? raw;
      if (body.skipExisting) {
        const c = getChapterContent(ch.id);
        if (c?.user_version?.trim() || c?.ai_draft?.trim()) continue;
      }
      const pre = runWritingPreflight(ch.id);
      selected.push({
        chapter_id: ch.id,
        volume_no,
        chapter_no: ch.chapter_no,
        title: ch.title || "未命名",
        source: pre.source,
        blocked: pre.blocked,
        blocking: pre.blocking.map((x) => ({ code: x.code, field: x.field, message: x.message })),
        warnings: pre.warnings.map((x) => ({ code: x.code, field: x.field, message: x.message }))
      });
    }

    return NextResponse.json({
      chapters: selected,
      blocking_count: selected.filter((x) => x.blocked).length,
      warning_count: selected.reduce((n, x) => n + x.warnings.length, 0)
    });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message || "批量写前检查失败" }, { status: 400 });
  }
}
