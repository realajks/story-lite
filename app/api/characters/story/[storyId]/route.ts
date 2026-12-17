import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { listCharacters, createCharacter, type CharacterInput } from "@/lib/services/characters";
import { getStory } from "@/lib/services/story";

type Ctx = { params: Promise<{ storyId: string }> };

const inputSchema = z.object({
  name: z.string().optional(), role: z.string().optional(),
  profile: z.string().optional(), relations: z.string().optional(), notes: z.string().optional(),
  dna: z.string().optional(),
  relations_list: z.array(z.object({ id: z.string(), note: z.string() })).optional()
}) as z.ZodType<CharacterInput>;

export async function GET(_req: NextRequest, { params }: Ctx) {
  const { storyId } = await params;
  if (!getStory(storyId)) return NextResponse.json({ error: "故事不存在" }, { status: 404 });
  return NextResponse.json({ characters: listCharacters(storyId) });
}

export async function POST(req: NextRequest, { params }: Ctx) {
  const { storyId } = await params;
  try {
    const input = inputSchema.parse(await req.json());
    const c = createCharacter(storyId, input);
    return NextResponse.json({ character: c }, { status: 201 });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
