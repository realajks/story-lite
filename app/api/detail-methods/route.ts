import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { listMethods, createMethod, methodConfigs, DEFAULT_METHOD } from "@/lib/services/detailMethods";

export async function GET() {
  return NextResponse.json({ methods: listMethods(), defaultMethod: DEFAULT_METHOD, configs: methodConfigs() });
}

export async function POST(req: NextRequest) {
  try {
    const body = z.object({ name: z.string().min(1), base: z.string().optional() }).parse(await req.json());
    return NextResponse.json({ ok: true, name: createMethod(body.name, body.base) });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
}
