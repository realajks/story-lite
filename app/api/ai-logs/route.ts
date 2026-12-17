import { NextRequest, NextResponse } from "next/server";
import { readAILogs, summarizeAILogs } from "@/lib/services/aiLog";

/**
 * AI 请求日志 / token 消耗统计：
 * GET /api/ai-logs?limit=200&workflow=planner&storyId=...&since=...&until=...
 * 返回 { records: 最近 N 条（新在前）, summary: 按同样筛选条件的合计 }
 */
export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const limit = Number(sp.get("limit") ?? "200");
  const filter = {
    limit: Number.isFinite(limit) ? limit : 200,
    workflow: sp.get("workflow") || undefined,
    storyId: sp.get("storyId") || undefined,
    since: sp.get("since") ? Number(sp.get("since")) : undefined,
    until: sp.get("until") ? Number(sp.get("until")) : undefined
  };
  // 先取全量（不含 limit）做汇总，再截取列表
  const all = readAILogs({ ...filter, limit: 2000 });
  return NextResponse.json({
    records: all.slice(0, filter.limit),
    summary: summarizeAILogs(all),
    now: Date.now()
  });
}
