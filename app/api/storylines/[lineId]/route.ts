import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { updateStorylineById, deleteStorylineById } from "@/lib/services/storylines";

type Ctx = { params: Promise<{ lineId: string }> };

const patchSchema = z.object({
  name: z.string().optional(),
  kind: z.enum(["主线", "支线"]).optional(),
  desc: z.string().optional(),
  characters: z.array(z.string()).optional(),
  goal: z.string().optional(),
  state: z.enum(["进行中", "已收束", "搁置"]).optional(),
  vol_from: z.number().int().positive().optional(),
  vol_to: z.number().int().positive().nullable().optional()
});

/** 单条故事线：PATCH 更新定义/状态 / DELETE 删除（引用处的 lines 悬空即忽略） */
export async function PATCH(req: NextRequest, { params }: Ctx) {
  const { lineId } = await params;
  const body = patchSchema.parse(await req.json());
  const updated = updateStorylineById(lineId, body);
  if (!updated) return NextResponse.json({ error: "故事线不存在" }, { status: 404 });
  return NextResponse.json({ storyline: updated });
}

export async function DELETE(_req: NextRequest, { params }: Ctx) {
  const { lineId } = await params;
  const ok = deleteStorylineById(lineId);
  if (!ok) return NextResponse.json({ error: "故事线不存在" }, { status: 404 });
  return NextResponse.json({ ok: true });
}
