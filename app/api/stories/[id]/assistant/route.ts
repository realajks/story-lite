import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  AssistantChatError, getAssistantChat, sendAssistantMessage
} from "@/lib/services/assistant";

type Ctx = { params: Promise<{ id: string }> };

function errorStatus(e: unknown): number {
  const status = (e as { status?: unknown })?.status;
  return typeof status === "number" ? status : 500;
}

/** 读取当前故事的 AI 助手对话与待确认操作。 */
export async function GET(_req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  try {
    return NextResponse.json(getAssistantChat(id));
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message || "读取助手对话失败" }, { status: errorStatus(e) });
  }
}

/** 发送一条助手指令：当前故事内容由服务器校验后执行，破坏性操作返回待确认。 */
export async function POST(req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  try {
    const body = z.object({ message: z.string().trim().min(1).max(8000) }).parse(await req.json());
    const result = await sendAssistantMessage(id, body.message, req.signal);
    return NextResponse.json(result);
  } catch (e) {
    if (e instanceof AssistantChatError) {
      return NextResponse.json({ error: e.message }, { status: e.status });
    }
    if (e instanceof z.ZodError) {
      return NextResponse.json({ error: "请求格式不正确：" + e.issues.slice(0, 4).map((i) => i.message).join("；") }, { status: 400 });
    }
    return NextResponse.json({ error: (e as Error).message || "AI 助手处理失败" }, { status: 500 });
  }
}
