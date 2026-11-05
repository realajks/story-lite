import { NextRequest, NextResponse } from "next/server";
import { addDocxMaterial } from "@/lib/services/materials";
import { getStory } from "@/lib/services/story";

type Ctx = { params: Promise<{ storyId: string }> };

/** docx 二进制上传：body=原文件字节；文件名经查询参数 name 传入 */
export async function POST(req: NextRequest, { params }: Ctx) {
  const { storyId } = await params;
  if (!getStory(storyId)) return NextResponse.json({ error: "故事不存在" }, { status: 404 });
  const name = new URL(req.url).searchParams.get("name") ?? "未命名.docx";
  try {
    const buf = Buffer.from(await req.arrayBuffer());
    if (buf.length === 0) return NextResponse.json({ error: "空文件" }, { status: 400 });
    const file = addDocxMaterial(storyId, decodeURIComponent(name), buf);
    return NextResponse.json({ added: file }, { status: 201 });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
}
