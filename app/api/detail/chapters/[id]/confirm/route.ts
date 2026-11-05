import { NextRequest, NextResponse } from "next/server";
import { confirmChapterDetail, chapterDetail } from "@/lib/services/detail";

type Ctx = { params: Promise<{ id: string }> };

export async function POST(_req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  confirmChapterDetail(id);
  return NextResponse.json({ ok: true, detail: chapterDetail(id) });
}
