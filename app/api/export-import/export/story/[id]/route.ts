import { NextRequest, NextResponse } from "next/server";
import { exportStoryZip } from "@/lib/services/exportImport";
import { getStory } from "@/lib/services/story";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  try {
    const story = getStory(id);
    if (!story) return NextResponse.json({ error: "项目不存在" }, { status: 404 });
    const buf = await exportStoryZip(id);
    return new NextResponse(new Uint8Array(buf), {
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="story-${encodeURIComponent(story.folder)}.zip"`
      }
    });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
}
