import { NextResponse } from "next/server";
import { listTemplates, DEFAULT_STYLE } from "@/lib/review/styles";

export async function GET() {
  return NextResponse.json({ templates: listTemplates(), default: DEFAULT_STYLE });
}
