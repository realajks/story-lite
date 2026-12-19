import { NextResponse } from "next/server";

/** 章级体量体检已退役（2026-12-18）；保留路由返回 410，提示调用方改用文字与剧情复核。 */
export async function POST() {
  return NextResponse.json(
    { error: "体量体检已退役；请使用「文字与剧情复核」查看综合评分与问题。" },
    { status: 410 }
  );
}
