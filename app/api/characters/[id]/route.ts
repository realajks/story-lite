import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { findCharacter, updateCharacter, deleteCharacter } from "@/lib/services/characters";

type Ctx = { params: Promise<{ id: string }> };

const patchSchema = z.object({
  name: z.string().optional(), role: z.string().optional(),
  profile: z.string().optional(), relations: z.string().optional(), notes: z.string().optional(),
  dna: z.string().optional(),
  relations_list: z.array(z.object({ id: z.string(), note: z.string() })).optional()
});

export async function GET(_req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  const found = findCharacter(id);
  if (!found) return NextResponse.json({ error: "角色不存在" }, { status: 404 });
  return NextResponse.json({ character: found.char });
}

export async function PATCH(req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  const patch = patchSchema.parse(await req.json());
  const c = updateCharacter(id, patch);
  if (!c) return NextResponse.json({ error: "角色不存在" }, { status: 404 });
  return NextResponse.json({ character: c });
}

export async function DELETE(_req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  if (!deleteCharacter(id)) return NextResponse.json({ error: "角色不存在" }, { status: 404 });
  return NextResponse.json({ ok: true });
}
