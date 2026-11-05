import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  listMaterials, addTextMaterial, deleteMaterial, updateMaterial, reorderProse,
  getMaterialText, findChapterMarkers, type MaterialCategory
} from "@/lib/services/materials";
import { getStory } from "@/lib/services/story";

type Ctx = { params: Promise<{ storyId: string }> };

const addSchema = z.object({
  files: z.array(z.object({
    name: z.string(),
    content: z.string(),
    category: z.enum(["idea", "setting", "characters", "prose", "other"]).optional(),
    kind: z.enum(["paste", "upload"]).optional()
  })).optional(),
  name: z.string().optional(),
  content: z.string().optional(),
  category: z.enum(["idea", "setting", "characters", "prose", "other"]).optional(),
  kind: z.enum(["paste", "upload"]).optional()
});

const patchSchema = z.object({
  fileId: z.string().optional(),
  patch: z.object({
    name: z.string().optional(),
    category: z.enum(["idea", "setting", "characters", "prose", "other"]).optional()
  }).optional(),
  order: z.array(z.string()).optional()
});

export async function GET(req: NextRequest, { params }: Ctx) {
  const { storyId } = await params;
  const story = getStory(storyId);
  if (!story) return NextResponse.json({ error: "故事不存在" }, { status: 404 });
  const fileId = new URL(req.url).searchParams.get("file");
  if (fileId) {
    const content = getMaterialText(storyId, fileId);
    if (content === null) return NextResponse.json({ error: "材料不存在" }, { status: 404 });
    return NextResponse.json({ fileId, content, markers: findChapterMarkers(content) });
  }
  return NextResponse.json(listMaterials(storyId));
}

export async function POST(req: NextRequest, { params }: Ctx) {
  const { storyId } = await params;
  if (!getStory(storyId)) return NextResponse.json({ error: "故事不存在" }, { status: 404 });
  try {
    const body = addSchema.parse(await req.json());
    const added: ReturnType<typeof addTextMaterial>[] = [];
    if (Array.isArray(body.files)) {
      for (const f of body.files) {
        added.push(addTextMaterial(storyId, {
          name: f.name,
          content: f.content,
          category: f.category as MaterialCategory | undefined,
          kind: f.kind as "paste" | "upload" | undefined
        }));
      }
    } else if (typeof body.content === "string") {
      added.push(addTextMaterial(storyId, {
        name: body.name ?? "粘贴文本",
        content: body.content,
        category: body.category as MaterialCategory | undefined,
        kind: body.kind as "paste" | "upload" | undefined
      }));
    } else {
      return NextResponse.json({ error: "缺少 content" }, { status: 400 });
    }
    return NextResponse.json({ added, index: listMaterials(storyId) }, { status: 201 });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
}

export async function PATCH(req: NextRequest, { params }: Ctx) {
  const { storyId } = await params;
  try {
    const body = patchSchema.parse(await req.json());
    if (body.order) {
      reorderProse(storyId, body.order);
      return NextResponse.json({ index: listMaterials(storyId) });
    }
    if (body.fileId && body.patch) {
      const m = updateMaterial(storyId, body.fileId, body.patch);
      if (!m) return NextResponse.json({ error: "材料不存在" }, { status: 404 });
      return NextResponse.json({ file: m, index: listMaterials(storyId) });
    }
    return NextResponse.json({ error: "缺少操作参数" }, { status: 400 });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
}

export async function DELETE(req: NextRequest, { params }: Ctx) {
  const { storyId } = await params;
  const body = await req.json().catch(() => ({}));
  const fileId = (body as { fileId?: string }).fileId ?? new URL(req.url).searchParams.get("fileId");
  if (!fileId || !deleteMaterial(storyId, fileId)) {
    return NextResponse.json({ error: "材料不存在" }, { status: 404 });
  }
  return NextResponse.json({ ok: true, index: listMaterials(storyId) });
}
