import { NextRequest, NextResponse } from "next/server";
import { getChapter, updateChapter } from "@/lib/services/outline";
import { auditChapterPlan, normalizeChapterPlan } from "@/lib/services/chapterPlan";

type Ctx = { params: Promise<{ id: string }> };

/** 读取本章章纲（实验管线） */
export async function GET(_req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  const ch = getChapter(id);
  if (!ch) return NextResponse.json({ error: "章节不存在" }, { status: 404 });
  return NextResponse.json({ plan: ch.plan ?? null, warnings: ch.plan ? auditChapterPlan(ch.plan) : [] });
}

/** 手动保存/编辑本章章纲（不调 AI） */
export async function PATCH(req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  const ch = getChapter(id);
  if (!ch) return NextResponse.json({ error: "章节不存在" }, { status: 404 });
  try {
    const body = await req.json();
    const raw = (body as { plan?: unknown })?.plan ?? body;
    const plan = normalizeChapterPlan(raw, ch.chapter_no, ch.word_target || 3000, ch.plan?.model);
    if (!plan) return NextResponse.json({ error: "章纲无效：至少 3 条事件、章纲 ≥40 字" }, { status: 400 });
    plan.generated_at = ch.plan?.generated_at ?? plan.generated_at;
    plan.edited_at = Date.now();
    updateChapter(id, { plan });
    return NextResponse.json({ plan, warnings: auditChapterPlan(plan) });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
}
