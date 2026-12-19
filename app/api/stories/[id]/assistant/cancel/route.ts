import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { AssistantChatError, cancelAssistantPending } from "@/lib/services/assistant";

type Ctx = { params: Promise<{ id: string }> };

/** 取消待确认的助手动作，不执行任何更改。 */
export async function POST(req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  try {
    const body = z.object({ pendingId: z.string().optional() }).parse(await req.json().catch(() => ({})));
    const result = await cancelAssistantPending(id, body.pendingId);
    return NextResponse.json(result);
  } catch (e) {
    if (e instanceof AssistantChatError) {
      return NextResponse.json({ error: e.message }, { status: e.status });
    }
    return NextResponse.json({ error: (e as Error).message || "取消操作失败" }, { status: 500 });
  }
}
