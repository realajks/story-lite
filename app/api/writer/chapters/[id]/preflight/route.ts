import { NextRequest, NextResponse } from "next/server";
import { getChapter } from "@/lib/services/outline";
import { runWritingPreflight } from "@/lib/services/writingPreflight";

type Ctx = { params: Promise<{ id: string }> };

/** 写前检查（纯规则，不调用 AI，不改分镜/正文） */
export async function GET(_req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  if (!getChapter(id)) return NextResponse.json({ error: "章节不存在" }, { status: 404 });
  try {
    return NextResponse.json(runWritingPreflight(id));
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
}

export async function POST(_req: NextRequest, { params }: Ctx) {
  return GET(_req, { params });
}
