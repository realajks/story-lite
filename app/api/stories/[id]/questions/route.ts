import { NextRequest, NextResponse } from "next/server";
import { listQuestions, deleteQuestions } from "@/lib/services/story";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  return NextResponse.json({ questions: listQuestions(id) });
}

export async function DELETE(_req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  deleteQuestions(id);
  return NextResponse.json({ ok: true });
}
