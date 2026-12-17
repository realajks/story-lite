import { NextResponse } from "next/server";
export async function GET() {
  return NextResponse.json({ ok: true, version: "0.9.0", time: Date.now() });
}
