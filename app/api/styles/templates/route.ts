import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { listTemplates, createTemplate, DEFAULT_STYLE } from "@/lib/review/styles";

export async function GET() {
  return NextResponse.json({ templates: listTemplates(), default: DEFAULT_STYLE });
}

export async function POST(req: NextRequest) {
  try {
    const body = z.object({ name: z.string().min(1), base: z.string().optional() }).parse(await req.json());
    const n = createTemplate(body.name, body.base);
    return NextResponse.json({ ok: true, name: n });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
}
