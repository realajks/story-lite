import { NextRequest, NextResponse } from "next/server";
import { outlineTree } from "@/lib/services/outline";

type Ctx = { params: Promise<{ storyId: string }> };

export async function GET(_req: NextRequest, { params }: Ctx) {
  const { storyId } = await params;
  return NextResponse.json(outlineTree(storyId));
}
