import { NextRequest, NextResponse } from "next/server";
import { resetTemplate } from "@/lib/review/styles";

type Ctx = { params: Promise<{ name: string }> };

export async function POST(_req: NextRequest, { params }: Ctx) {
  const { name } = await params;
  const content = resetTemplate(name);
  return NextResponse.json({ ok: true, content });
}
