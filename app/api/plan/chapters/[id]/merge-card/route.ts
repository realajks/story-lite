import { NextRequest, NextResponse } from "next/server";
import { mergeCardAndAnchors } from "@/lib/services/planMerge";

type Ctx = { params: Promise<{ id: string }> };

/** 把旧策划卡骨架 + 场次锚点并进本章实验章纲（不调 AI；不覆盖旧卡/旧细纲） */
export async function POST(_req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  try {
    const result = mergeCardAndAnchors(id);
    return NextResponse.json({ result });
  } catch (e) {
    const msg = (e as Error).message;
    return NextResponse.json({ error: msg }, { status: msg.includes("不存在") || msg.includes("还没有") ? 404 : 500 });
  }
}
