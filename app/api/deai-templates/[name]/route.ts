import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  deleteDeAITemplate,
  getDeAITemplateContent,
  saveDeAITemplate
} from "@/lib/deai/templates";

type Ctx = { params: Promise<{ name: string }> };

export async function GET(_req: NextRequest, { params }: Ctx) {
  const { name } = await params;
  return NextResponse.json({ name, content: getDeAITemplateContent(name) });
}

export async function PUT(req: NextRequest, { params }: Ctx) {
  const { name } = await params;
  try {
    const body = z.object({ content: z.string().min(1) }).parse(await req.json());
    saveDeAITemplate(name, body.content);
    return NextResponse.json({ ok: true, name });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
}

export async function DELETE(_req: NextRequest, { params }: Ctx) {
  const { name } = await params;
  try {
    deleteDeAITemplate(name);
    return NextResponse.json({ ok: true });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
}
