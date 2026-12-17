import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requestBatchCancel } from "@/lib/services/jobs";

/**
 * 请求停止批量成章：不会打断正在生成的那一章，当前章写完后停止（避免留下半章）。
 * 停止结果会随批量接口的返回（result.stopped_reason = "cancelled"）一起给出。
 */
export async function POST(req: NextRequest) {
  try {
    const body = z.object({ storyId: z.string().min(1) }).parse(await req.json());
    requestBatchCancel(body.storyId);
    return NextResponse.json({ ok: true, message: "已请求停止：当前章写完后停止" });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
}
