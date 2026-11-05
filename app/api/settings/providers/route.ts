import { NextResponse } from "next/server";
import { PROVIDER_NAMES, PROVIDER_LABELS } from "@/lib/services/settings";

export async function GET() {
  return NextResponse.json({ names: PROVIDER_NAMES, labels: PROVIDER_LABELS });
}
