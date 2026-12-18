import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getMethodContent, saveMethod, deleteMethod, parseModeChain, parseStoryboardMethod } from "@/lib/services/detailMethods";

type Ctx = { params: Promise<{ name: string }> };

export async function GET(_req: NextRequest, { params }: Ctx) {
  const { name } = await params;
  const content = getMethodContent(name);
  const parsed = parseStoryboardMethod(content);
  return NextResponse.json({ name, content, config: parsed.config, body: parsed.body, errors: parsed.errors, modeChain: parseModeChain(content) });
}

export async function PUT(req: NextRequest, { params }: Ctx) {
  const { name } = await params;
  const body = z.object({ content: z.string().min(1) }).parse(await req.json());
  try {
    saveMethod(name, body.content);
    return NextResponse.json({ ok: true, name });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
}

export async function DELETE(_req: NextRequest, { params }: Ctx) {
  const { name } = await params;
  try {
    deleteMethod(name);
    return NextResponse.json({ ok: true });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
}
