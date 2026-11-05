import { NextRequest, NextResponse } from "next/server";
import { resetSkill, readSkill, SKILL_NAMES, type SkillName } from "@/lib/skills/skills";

type Ctx = { params: Promise<{ name: string }> };

export async function POST(_req: NextRequest, { params }: Ctx) {
  const { name } = await params;
  if (!(SKILL_NAMES as string[]).includes(name)) return NextResponse.json({ error: "未知 skill" }, { status: 404 });
  resetSkill(name as SkillName);
  return NextResponse.json({ ok: true, content: readSkill(name as SkillName) });
}
