import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { answerQuestion } from "@/lib/services/story";

type Ctx = { params: Promise<{ qid: string }> };

export async function POST(req: NextRequest, { params }: Ctx) {
  const { qid } = await params;
  const answer = z.string().min(1).parse((await req.json()).answer ?? "");
  answerQuestion(qid, answer);
  return NextResponse.json({ ok: true });
}
