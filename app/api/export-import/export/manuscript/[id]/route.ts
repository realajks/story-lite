import { NextRequest, NextResponse } from "next/server";
import { buildManuscript, readManuscriptData, type ManuscriptFormat, type ManuscriptScope } from "@/lib/services/manuscript";

type Ctx = { params: Promise<{ id: string }> };

/**
 * 正文导出：GET /api/export-import/export/manuscript/:id
 *   ?stats=1                      → 返回章数/字数统计（导出对话框用）
 *   ?scope=written|locked&format=txt|md → 直接下载整本正文
 */
export async function GET(req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  const url = new URL(req.url);
  const scope: ManuscriptScope = url.searchParams.get("scope") === "locked" ? "locked" : "written";
  const format: ManuscriptFormat = url.searchParams.get("format") === "md" ? "md" : "txt";

  try {
    if (url.searchParams.get("stats")) {
      const data = readManuscriptData(id);
      return NextResponse.json({ ...data.stats, title: data.story.title });
    }

    const r = buildManuscript(id, scope, format);
    const type = format === "md" ? "text/markdown; charset=utf-8" : "text/plain; charset=utf-8";
    return new NextResponse(r.content, {
      headers: {
        "Content-Type": type,
        "Content-Disposition": `attachment; filename="${encodeURIComponent(r.filename)}"`,
        "X-Manuscript-Chapters": String(r.chapters),
        "X-Manuscript-Words": String(r.words)
      }
    });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
}
