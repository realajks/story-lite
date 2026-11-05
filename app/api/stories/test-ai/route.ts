import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { resolveClient } from "@/lib/services/settings";

export async function POST(req: NextRequest) {
  const body = z.object({ provider: z.string().optional() }).parse(await req.json());
  try {
    const client = resolveClient(body.provider);
    const ready = client.ready();
    if (!ready.ok) return NextResponse.json({ ok: false, message: ready.reason }, { status: 400 });
    const text = await client.chat([{ role: "user", content: "回复两个字：正常" }], { maxTokens: 16 });
    return NextResponse.json({ ok: true, message: `连通成功（${client.model}）：${text.slice(0, 30)}` });
  } catch (e) {
    return NextResponse.json({ ok: false, message: (e as Error).message.slice(0, 300) });
  }
}
