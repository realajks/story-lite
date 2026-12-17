import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { listCharacters, deleteCharacter } from "@/lib/services/characters";

type Ctx = { params: Promise<{ storyId: string }> };

/** 按名字删除角色（定稿归纳提示「疑似路人」后，用户点一下清理） */
export async function POST(req: NextRequest, { params }: Ctx) {
  const { storyId } = await params;
  try {
    const body = z.object({ names: z.array(z.string().min(1)).min(1).max(50) }).parse(await req.json());
    const want = new Set(body.names.map((n) => n.trim()).filter(Boolean));
    const removed: string[] = [];
    for (const c of listCharacters(storyId)) {
      if (want.has((c.name || "").trim())) {
        if (deleteCharacter(c.id)) removed.push(c.name);
      }
    }
    return NextResponse.json({ ok: true, removed });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
}
