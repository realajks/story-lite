import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getTemplateContent, saveTemplate, deleteTemplate } from "@/lib/review/styles";

type Ctx = { params: Promise<{ name: string }> };

export async function GET(_req: NextRequest, { params }: Ctx) {
  const { name } = await params;
  return NextResponse.json({ name, content: getTemplateContent(name) });
}

export async function PUT(req: NextRequest, { params }: Ctx) {
  const { name } = await params;
  const body = z.object({ content: z.string().min(1) }).parse(await req.json());
  saveTemplate(name, body.content);
  return NextResponse.json({ ok: true, name });
}

export async function DELETE(_req: NextRequest, { params }: Ctx) {
  const { name } = await params;
  try {
    deleteTemplate(name);
    return NextResponse.json({ ok: true });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
}
