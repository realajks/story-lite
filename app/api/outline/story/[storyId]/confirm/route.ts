import { NextRequest, NextResponse } from "next/server";
import { confirmOutline, outlineTree } from "@/lib/services/outline";

type Ctx = { params: Promise<{ storyId: string }> };

export async function POST(_req: NextRequest, { params }: Ctx) {
  const { storyId } = await params;
  confirmOutline(storyId);
  return NextResponse.json({ ok: true, tree: outlineTree(storyId) });
}
