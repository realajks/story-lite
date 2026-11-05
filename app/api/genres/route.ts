import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { listGenres, createGenre } from "@/lib/review/genres";

export async function GET() {
  return NextResponse.json({ genres: listGenres() });
}

export async function POST(req: NextRequest) {
  try {
    const body = z.object({ name: z.string().min(1), base: z.string().optional() }).parse(await req.json());
    return NextResponse.json({ ok: true, name: createGenre(body.name, body.base) });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
}
