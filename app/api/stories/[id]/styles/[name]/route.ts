import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { DEFAULT_STYLE, listStoryStyles, readStoryStyle, saveStoryStyle } from "@/lib/review/styles";
import { getStory, updateStory } from "@/lib/services/story";

type Ctx = { params: Promise<{ id: string; name: string }> };

/** 读取故事级文风副本内容 */
export async function GET(_req: NextRequest, { params }: Ctx) {
  const { id, name } = await params;
  if (!getStory(id)) return NextResponse.json({ error: "故事不存在" }, { status: 404 });
  return NextResponse.json({ name, content: readStoryStyle(id, name) });
}

/** 手动编辑故事级文风副本（仅本故事生效；写前自动备份 vN） */
export async function PUT(req: NextRequest, { params }: Ctx) {
  const { id, name } = await params;
  if (!getStory(id)) return NextResponse.json({ error: "故事不存在" }, { status: 404 });
  try {
    const body = z.object({ content: z.string() }).parse(await req.json());
    const version = saveStoryStyle(id, name, body.content);
    return NextResponse.json({ ok: true, name, version });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
}

export async function PATCH(req: NextRequest, { params }: Ctx) {
  const { id, name } = await params;
  const story = getStory(id);
  if (!story) return NextResponse.json({ error: "故事不存在" }, { status: 404 });
  const body = z.object({ enabled: z.boolean() }).parse(await req.json());
  if (name === DEFAULT_STYLE) {
    return NextResponse.json({ error: "默认文风为基础文风，不可停用" }, { status: 400 });
  }
  const off = new Set(story.style_off ?? []);
  if (body.enabled) off.delete(name);
  else off.add(name);
  await updateStory(id, { style_off: [...off] });
  return NextResponse.json({ ok: true, disabled: [...off] });
}
