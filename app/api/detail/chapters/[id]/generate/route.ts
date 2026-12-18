import { NextResponse } from "next/server";

/**
 * 旧版剧情点细纲生成入口已退役（2026-12-18）。
 * 分镜细纲是唯一的新规划来源：请使用 /api/storyboards/chapters/[id]/generate 与细纲方法论库。
 * 旧 detail 数据仍可读取，供没有分镜的历史章节回退；状态码 410 提醒调用方不要继续写旧数据。
 */
export async function POST() {
  return NextResponse.json(
    { error: "旧版剧情点细纲生成已退役；请改用镜头感分镜细纲（分镜方法论库）生成。" },
    { status: 410 }
  );
}
