import { NextResponse } from "next/server";
import { listSkills } from "@/lib/skills/skills";

export async function GET() {
  return NextResponse.json({ skills: listSkills() });
}
