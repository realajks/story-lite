import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  AssistantChatError, confirmAssistantPending
} from "@/lib/services/assistant";

type Ctx = { params: Promise<{ id: string }> };

/** 用户明确确认后，整批执行待确认的助手动作。 */
export async function POST(req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  try {
    const body = z.object({ pendingId: z.string().optional() }).parse(await req.json().catch(() => ({})));
    const result = await confirmAssistantPending(id, body.pendingId);
    return NextResponse.json(result);
  } catch (e) {
    if (e instanceof AssistantChatError) {
      return NextResponse.json({ error: e.message }, { status: e.status });
    }
    return NextResponse.json({ error: (e as Error).message || "确认操作失败" }, { status: 500 });
  }
}
