import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  createDeAITemplate,
  DEFAULT_DEAI_TEMPLATE,
  listDeAITemplates
} from "@/lib/deai/templates";

export async function GET() {
  return NextResponse.json({ templates: listDeAITemplates(), default: DEFAULT_DEAI_TEMPLATE });
}

export async function POST(req: NextRequest) {
  try {
    const body = z.object({ name: z.string().min(1), base: z.string().optional() }).parse(await req.json());
    const n = createDeAITemplate(body.name, body.base);
    return NextResponse.json({ ok: true, name: n });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
}
