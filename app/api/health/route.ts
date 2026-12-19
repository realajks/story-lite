import { NextResponse } from "next/server";
export async function GET() {
  return NextResponse.json({ ok: true, version: "0.92", time: Date.now() });
}
