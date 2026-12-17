import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getPlotPoint, updatePlotPoint, deletePlotPoint } from "@/lib/services/detail";

type Ctx = { params: Promise<{ id: string }> };

const patchSchema = z.object({
  function: z.string().optional(),
  summary: z.string().optional(),
  word_estimate: z.number().optional(),
  crosses_chapter: z.union([z.number(), z.boolean()]).optional(),
  status: z.string().optional(),
  mode: z.string().optional(), // 写法模式（通用透传，值域由方法论套声明）
  lines: z.array(z.string()).optional(), // 本剧情点推进的故事线 id（多线规划）
  act: z.number().optional(),
  goal: z.string().optional(),
  obstacle: z.string().optional(),
  cost: z.string().optional(),
  intensity: z.number().optional(),
  hook: z.string().optional(),
  payoff: z.string().optional(),
  pov: z.string().optional(),
  midpoint: z.union([z.number(), z.boolean()]).optional(),
  props: z.array(z.string()).optional(),
  where: z.string().optional(),
  // 伏笔联动（不进 detail.json 剧情点行，只驱动伏笔便签）
  foreshadow: z.boolean().optional(),
  foreshadow_note: z.string().optional(),
  resolves_foreshadow: z.array(z.string()).optional()
});

export async function GET(_req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  const pp = getPlotPoint(id);
  if (!pp) return NextResponse.json({ error: "剧情点不存在" }, { status: 404 });
  return NextResponse.json({ plot_point: pp });
}

export async function PATCH(req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  const body = patchSchema.parse(await req.json());
  const { foreshadow, foreshadow_note, resolves_foreshadow, crosses_chapter, midpoint, ...rest } = body;
  const rowPatch: Record<string, unknown> = {
    ...rest,
    ...(midpoint !== undefined ? { midpoint: midpoint === true ? 1 : midpoint === false ? 0 : midpoint } : {}),
    ...(crosses_chapter !== undefined
      ? { crosses_chapter: crosses_chapter === true ? 1 : crosses_chapter === false ? 0 : crosses_chapter }
      : {})
  };
  const extra = (foreshadow !== undefined || resolves_foreshadow !== undefined)
    ? { foreshadow, foreshadow_note, resolves_foreshadow }
    : undefined;
  const pp = updatePlotPoint(id, rowPatch as Partial<Parameters<typeof updatePlotPoint>[1]>, extra);
  if (!pp) return NextResponse.json({ error: "剧情点不存在" }, { status: 404 });
  return NextResponse.json({ plot_point: pp });
}

export async function DELETE(_req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  deletePlotPoint(id);
  return NextResponse.json({ ok: true });
}
