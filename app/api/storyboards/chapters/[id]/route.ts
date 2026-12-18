import { NextRequest, NextResponse } from "next/server";
import { getChapter } from "@/lib/services/outline";
import { auditStoryboard, getStoryboard, saveStoryboard, storyboardMethodForChapter, type StoryboardStatus } from "@/lib/services/storyboard";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  const ch = getChapter(id);
  if (!ch) return NextResponse.json({ error: "章节不存在" }, { status: 404 });
  const storyboard = getStoryboard(id);
  const method = storyboardMethodForChapter(id);
  return NextResponse.json({
    storyboard,
    warnings: storyboard ? auditStoryboard(storyboard, ch, method.config) : [],
    target_words: ch.word_target,
    method: { name: method.name, config: method.config }
  });
}

export async function PATCH(req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  const ch = getChapter(id);
  if (!ch) return NextResponse.json({ error: "章节不存在" }, { status: 404 });
  try {
    const body = await req.json().catch(() => ({})) as { storyboard?: unknown; status?: unknown };
    const raw = body.storyboard ?? body;
    const status = body.status === "confirmed"
      ? "confirmed" as StoryboardStatus
      : body.status === "draft"
        ? "draft" as StoryboardStatus
        : undefined;
    const storyboard = await saveStoryboard(id, raw, { status });
    const method = storyboardMethodForChapter(id);
    return NextResponse.json({ storyboard, warnings: auditStoryboard(storyboard, ch, method.config), method: { name: method.name, config: method.config } });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
}
