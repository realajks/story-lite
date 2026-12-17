import { NextRequest, NextResponse } from "next/server";
import { mergePlanIntoPoints } from "@/lib/services/planMerge";

type Ctx = { params: Promise<{ id: string }> };

/** 把章纲事件表拆散并进既有剧情点（props/where/payoff/midpoint），章级只留 4 行骨架 */
export async function POST(_req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  try {
    const result = mergePlanIntoPoints(id);
    return NextResponse.json({ result });
  } catch (e) {
    const msg = (e as Error).message;
    return NextResponse.json({ error: msg }, { status: msg.includes("不存在") || msg.includes("还没有") ? 404 : 500 });
  }
}
