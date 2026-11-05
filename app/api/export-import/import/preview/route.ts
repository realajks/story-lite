import { NextRequest, NextResponse } from "next/server";
import { makeImportPreview, storePreviewZip } from "@/lib/services/exportImport";

export async function POST(req: NextRequest) {
  try {
    const buf = Buffer.from(await req.arrayBuffer());
    if (!buf || buf.length === 0) {
      return NextResponse.json({ error: "请以二进制方式上传 zip 文件" }, { status: 400 });
    }
    const preview = makeImportPreview(buf);
    const stored = storePreviewZip(buf);
    preview.id = stored.id;
    return NextResponse.json(preview);
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
}
