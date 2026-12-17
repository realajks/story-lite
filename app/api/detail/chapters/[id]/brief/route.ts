import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { saveChapterBrief, chapterDetail } from "@/lib/services/detail";
import { getChapter } from "@/lib/services/outline";

type Ctx = { params: Promise<{ id: string }> };

/**
 * PATCH：手动保存本章规格（无 AI、不改剧情点）。
 * 规格的 AI 生成只随「生成细纲」一起产出（不再提供单独补规格的接口）。
 */
export async function PATCH(req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  try {
    const ch = getChapter(id);
    if (!ch) return NextResponse.json({ error: "章节不存在" }, { status: 404 });
    const body = z.record(z.unknown()).parse(await req.json());
    const brief = saveChapterBrief(id, body as unknown as Parameters<typeof saveChapterBrief>[1]);
    if (!brief) return NextResponse.json({ error: "保存失败：章目录不存在" }, { status: 404 });
    return NextResponse.json({ brief, detail: chapterDetail(id) });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
}
