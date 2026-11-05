import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { addPlotPoint } from "@/lib/services/detail";
import { getChapter } from "@/lib/services/outline";

type Ctx = { params: Promise<{ id: string }> };

/** 手动加剧情点：缺省末尾；body.before_plot_point_id 存在时插入到该剧情点前 */
export async function POST(req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  const ch = getChapter(id);
  if (!ch) return NextResponse.json({ error: "章节不存在" }, { status: 404 });
  const body = z.object({ before_plot_point_id: z.string().optional() }).parse(await req.json());
  const pp = await addPlotPoint(id, body.before_plot_point_id);
  return NextResponse.json({ plot_point: pp }, { status: 201 });
}
