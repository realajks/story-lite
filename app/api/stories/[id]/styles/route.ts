import { NextRequest, NextResponse } from "next/server";
import { listStoryStyles, listTemplates, storyStyleDiffs, DEFAULT_STYLE } from "@/lib/review/styles";
import { getStory } from "@/lib/services/story";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  const story = getStory(id);
  if (!story) return NextResponse.json({ error: "故事不存在" }, { status: 404 });
  const copies = listStoryStyles(id);
  const off = new Set(story.style_off ?? []);
  return NextResponse.json({
    story: copies,
    enabled: copies.filter((n) => !off.has(n)),
    disabled: copies.filter((n) => off.has(n)),
    library: listTemplates(),
    diffs: storyStyleDiffs(id),
    default: story.default_style || DEFAULT_STYLE
  });
}
