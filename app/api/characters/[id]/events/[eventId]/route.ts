import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { updateStoryEvent, deleteStoryEvent } from "@/lib/services/characters";

type Ctx = { params: Promise<{ id: string; eventId: string }> };

/** 编辑单条人物经历摘要 */
export async function PATCH(req: NextRequest, { params }: Ctx) {
  const { id, eventId } = await params;
  try {
    const body = z.object({ summary: z.string() }).parse(await req.json());
    const c = updateStoryEvent(id, eventId, body.summary);
    if (!c) return NextResponse.json({ error: "人物或经历不存在" }, { status: 404 });
    return NextResponse.json({ ok: true, character: c });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
}

/** 删除单条人物经历 */
export async function DELETE(_req: NextRequest, { params }: Ctx) {
  const { id, eventId } = await params;
  const c = deleteStoryEvent(id, eventId);
  if (!c) return NextResponse.json({ error: "人物或经历不存在" }, { status: 404 });
  return NextResponse.json({ ok: true, character: c });
}
