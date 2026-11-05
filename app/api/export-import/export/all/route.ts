import { NextResponse } from "next/server";
import { exportAllZip } from "@/lib/services/exportImport";

export async function GET() {
  try {
    const buf = await exportAllZip();
    return new NextResponse(new Uint8Array(buf), {
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="story-lite-all-${Date.now()}.zip"`
      }
    });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
}
