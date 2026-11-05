import { NextRequest, NextResponse } from "next/server";
import { loadPreviewZip, cleanupPreviewZip, applyImport } from "@/lib/services/exportImport";

export async function POST(req: NextRequest) {
  const { id, overwrite } = (await req.json()) as { id?: string; overwrite?: boolean };
  if (!id) return NextResponse.json({ error: "缺少 preview id" }, { status: 400 });
  try {
    const buf = loadPreviewZip(id);
    if (!buf) return NextResponse.json({ error: "导入会话不存在或已过期，请重新上传" }, { status: 404 });
    const result = applyImport(buf, overwrite === true);
    cleanupPreviewZip(id);
    return NextResponse.json(result);
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
}
