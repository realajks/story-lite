import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { readSkill, saveSkill, SKILL_NAMES, type SkillName } from "@/lib/skills/skills";

type Ctx = { params: Promise<{ name: string }> };

function isSkill(n: string): n is SkillName {
  return (SKILL_NAMES as string[]).includes(n);
}

export async function GET(_req: NextRequest, { params }: Ctx) {
  const { name } = await params;
  if (!isSkill(name)) return NextResponse.json({ error: "未知 skill" }, { status: 404 });
  return NextResponse.json({ name, content: readSkill(name) });
}

export async function PUT(req: NextRequest, { params }: Ctx) {
  const { name } = await params;
  if (!isSkill(name)) return NextResponse.json({ error: "未知 skill" }, { status: 404 });
  const body = z.object({ content: z.string().min(1) }).parse(await req.json());
  try {
    saveSkill(name, body.content);
    return NextResponse.json({ ok: true, name });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
}
