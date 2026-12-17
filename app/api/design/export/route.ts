import { NextRequest, NextResponse } from "next/server";
import { exportDesignMarkdown } from "@/lib/services/designDoc";
import { getStory } from "@/lib/services/story";

/** 导出当前故事为设计稿模板 Markdown（可用于修改后重新导入） */
export async function GET(req: NextRequest) {
  const storyId = req.nextUrl.searchParams.get("storyId") ?? "";
  if (!storyId) return NextResponse.json({ error: "缺少 storyId" }, { status: 400 });
  const story = getStory(storyId);
  if (!story) return NextResponse.json({ error: "故事不存在" }, { status: 404 });
  try {
    const md = exportDesignMarkdown(storyId);
    const name = `${(story.title || "story").replace(/[\\/:*?"<>|]/g, "_")}-设计稿.md`;
    const asFile = req.nextUrl.searchParams.get("download") === "1";
    return new NextResponse(md, {
      status: 200,
      headers: {
        "Content-Type": "text/markdown; charset=utf-8",
        ...(asFile ? { "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(name)}` } : {})
      }
    });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
