import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { movePlotPoint } from "@/lib/services/detail";

type Ctx = { params: Promise<{ id: string }> };

/** 上移/下移剧情点：dir=-1 前移一位、+1 后移一位；已在边界时 noop */
export async function POST(req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  const body = z.object({ dir: z.union([z.literal(-1), z.literal(1)]) }).parse(await req.json());
  const pp = await movePlotPoint(id, body.dir);
  if (!pp) return NextResponse.json({ error: "剧情点不存在" }, { status: 404 });
  return NextResponse.json({ plot_point: pp });
}
