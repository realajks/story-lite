import { NextRequest, NextResponse } from "next/server";
import { getChapter } from "@/lib/services/outline";
import { resolveClientFor, isWorkflowEnabled } from "@/lib/services/settings";
import { generateShotMap, getShotMapView } from "@/lib/services/shotMap";

type Ctx = { params: Promise<{ id: string }> };

/** 当前章正文→分镜的段落归属；不匹配时返回 stale，颜色应隐藏。 */
export async function GET(_req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  if (!getChapter(id)) return NextResponse.json({ error: "章节不存在" }, { status: 404 });
  try {
    return NextResponse.json(await getShotMapView(id));
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
}

/** 生成/重新生成段落映射；固定使用 chapterOutline 工作流，避免随写作模型变化。 */
export async function POST(req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  if (!getChapter(id)) return NextResponse.json({ error: "章节不存在" }, { status: 404 });
  if (!isWorkflowEnabled("chapterOutline")) {
    return NextResponse.json({ error: "工作流「章纲 / 细纲」未启用（AI 设置 → 工作流编辑器开启）" }, { status: 400 });
  }
  const client = resolveClientFor("chapterOutline");
  const ready = client.ready();
  if (!ready.ok) return NextResponse.json({ error: ready.reason }, { status: 400 });
  const body = await req.json().catch(() => ({})) as { force?: boolean };
  try {
    return NextResponse.json(await generateShotMap(id, client, { force: body.force === true }));
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
