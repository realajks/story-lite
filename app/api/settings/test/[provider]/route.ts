import { NextRequest, NextResponse } from "next/server";
import { testProvider, PROVIDER_NAMES } from "@/lib/services/settings";

type Ctx = { params: Promise<{ provider: string }> };

export async function POST(_req: NextRequest, { params }: Ctx) {
  const { provider } = await params;
  if (!PROVIDER_NAMES.includes(provider as never)) {
    return NextResponse.json({ ok: false, message: "未知提供方" }, { status: 400 });
  }
  return NextResponse.json(await testProvider(provider as never));
}
