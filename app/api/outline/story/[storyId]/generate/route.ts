import { NextRequest, NextResponse } from "next/server";
import { generateOutline, outlineTree } from "@/lib/services/outline";
import { resolveClientFor, isWorkflowEnabled } from "@/lib/services/settings";
import { withJob } from "@/lib/services/jobs";
import { buildOldSnapshot, cleanupForOutlineRegen } from "@/lib/services/replanCleanup";

type Ctx = { params: Promise<{ storyId: string }> };

export async function POST(req: NextRequest, { params }: Ctx) {
  const { storyId } = await params;
  try {
    if (!isWorkflowEnabled("planner")) return NextResponse.json({ error: "工作流「规划」未启用（AI 设置 → 工作流编辑器开启）" }, { status: 400 });
    const client = resolveClientFor("planner");
    const ready = client.ready();
    if (!ready.ok) return NextResponse.json({ error: ready.reason }, { status: 400 });
    const body = await req.json().catch(() => ({})) as { userIntent?: string };
    // 生成前快照旧树（AI 成功后按快照清理旧卷章衍生数据；AI 失败则不动）
    const snapshot = buildOldSnapshot(storyId);
    const result = await withJob(
      { kind: "outline", storyId, label: "生成整书大纲", workflow: "planner", model: client.model },
      (_update, signal) => generateOutline(client, storyId, { userIntent: body.userIntent, signal })
    );
    // AI 已成功产出新树 → 旧书卷章作废：便签提升/伏笔删/经历清
    const cleanup = cleanupForOutlineRegen(storyId, snapshot);
    return NextResponse.json({ result, tree: outlineTree(storyId), cleanup });
  } catch (e) {
    const msg = (e as Error).message;
    const code = msg.includes("正在进行中") || msg.includes("重复操作") ? 409 : 500;
    return NextResponse.json({ error: msg }, { status: code });
  }
}
