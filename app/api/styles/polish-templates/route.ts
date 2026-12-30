import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createPolishTemplate, DEFAULT_POLISH_STYLE, listPolishTemplates } from "@/lib/review/styles";

export async function GET() {
  return NextResponse.json({ templates: listPolishTemplates(), default: DEFAULT_POLISH_STYLE });
}

export async function POST(req: NextRequest) {
  try {
    const body = z.object({ name: z.string().min(1), base: z.string().optional() }).parse(await req.json());
    const name = createPolishTemplate(body.name, body.base);
    return NextResponse.json({ ok: true, name });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
}
