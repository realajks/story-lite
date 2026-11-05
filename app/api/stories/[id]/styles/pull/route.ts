import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { pullStoryStyles } from "@/lib/review/styles";
import { getStory } from "@/lib/services/story";

type Ctx = { params: Promise<{ id: string }> };

/** 用总库当前内容覆盖故事副本（覆盖更新；缺省全部模板，可指定部分） */
export async function POST(req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  if (!getStory(id)) return NextResponse.json({ error: "故事不存在" }, { status: 404 });
  try {
    const body = z
      .object({ names: z.array(z.string()).max(100).optional() })
      .parse(await req.json().catch(() => ({})));
    const r = pullStoryStyles(id, body.names);
    return NextResponse.json({ ok: true, updated: r.updated, skipped: r.skipped });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
}
