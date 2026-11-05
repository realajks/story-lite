import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { setShelved, deleteEntry } from "@/lib/services/foreshadow";

type Ctx = { params: Promise<{ id: string }> };

/**
 * 伏笔页状态开关（只改 搁置/待回收 元数据；内容与呼应仍只读、只能经细纲改）。
 */
export async function PATCH(req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  const body = z.object({ shelved: z.boolean() }).parse(await req.json());
  const ok = setShelved(id, body.shelved);
  if (!ok) return NextResponse.json({ error: body.shelved ? "该伏笔已有呼应记录，不能搁置" : "伏笔不存在" }, { status: 404 });
  return NextResponse.json({ ok: true });
}

/** 永久删除单条（仅限「搁置」状态） */
export async function DELETE(_req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  const r = deleteEntry(id);
  if (!r.ok) return NextResponse.json({ error: r.reason ?? "删除失败" }, { status: 400 });
  return NextResponse.json({ ok: true });
}
