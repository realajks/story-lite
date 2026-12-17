import { NextResponse } from "next/server";
import { listPolishTemplates, DEFAULT_POLISH_STYLE } from "@/lib/review/styles";

export async function GET() {
  return NextResponse.json({ templates: listPolishTemplates(), default: DEFAULT_POLISH_STYLE });
}
