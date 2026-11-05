import { NextRequest, NextResponse } from "next/server";
import { listStoryDirs } from "@/lib/services/storage";
import { readJSON } from "@/lib/services/storage";
import { confirmPendingForeshadow, ignorePendingForeshadow } from "@/lib/services/foreshadow";
import path from "node:path";
import type { PendingForeshadow } from "@/lib/services/foreshadow";

type Ctx = { params: Promise<{ pendingId: string }> };

/** POST=确认建档（转正式伏笔）；DELETE=忽略 */
export async function POST(_req: NextRequest, { params }: Ctx) {
  const { pendingId } = await params;
  for (const dir of listStoryDirs()) {
    const file = path.join(dir, "pending_foreshadows.json");
    const list = readJSON<PendingForeshadow[]>(file, []);
    const item = (Array.isArray(list) ? list : []).find((x) => x.id === pendingId);
    if (!item) continue;
    const res = confirmPendingForeshadow(item.story_id, pendingId);
    if (!res.ok) return NextResponse.json({ error: res.reason ?? "确认失败" }, { status: 400 });
    return NextResponse.json({ ok: true });
  }
  return NextResponse.json({ error: "候选不存在" }, { status: 404 });
}

export async function DELETE(_req: NextRequest, { params }: Ctx) {
  const { pendingId } = await params;
  for (const dir of listStoryDirs()) {
    const file = path.join(dir, "pending_foreshadows.json");
    const list = readJSON<PendingForeshadow[]>(file, []);
    const item = (Array.isArray(list) ? list : []).find((x) => x.id === pendingId);
    if (!item) continue;
    ignorePendingForeshadow(item.story_id, pendingId);
    return NextResponse.json({ ok: true });
  }
  return NextResponse.json({ error: "候选不存在" }, { status: 404 });
}
