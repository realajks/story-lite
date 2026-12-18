import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createStory, listStories, storyReadyness, type StoryInput } from "@/lib/services/story";
import { ensureFlowFirstChapter } from "@/lib/services/outline";

const characterSchema = z.object({
  name: z.string().optional().default(""),
  role: z.string().optional().default(""),
  note: z.string().optional().default("")
});
const storyInputSchema = z.object({
  title: z.string().optional(), genre: z.string().optional(), style: z.string().optional(),
  core_idea: z.string().optional(), characters: z.array(characterSchema).optional(),
  ending: z.string().optional(), target_words: z.number().int().positive().optional(),
  length_type: z.enum(["short", "medium", "long"]).optional(),
  volume_idea: z.string().optional(), story_brief: z.string().optional(), story_notes: z.string().optional(),
  story_template: z.string().optional(),
  detail_method: z.string().optional(),
  storyboard_method: z.string().optional(),
  architecture: z.enum(["volumes", "chapters", "flow"]).optional(),
  mode: z.enum(["simple", "full"]).optional(),
  extra: z.record(z.unknown()).optional()
}) as z.ZodType<StoryInput>;

export async function GET() {
  return NextResponse.json({ stories: listStories() });
}

export async function POST(req: NextRequest) {
  try {
    const input = storyInputSchema.parse(await req.json());
    const story = await createStory(input);
    if (story.architecture === "flow") ensureFlowFirstChapter(story.id);
    return NextResponse.json({ story, readiness: storyReadyness(story) }, { status: 201 });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
