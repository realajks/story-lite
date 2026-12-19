import { NextResponse } from "next/server";

/** 按体检定向扩写已随体量体检退役（2026-12-18）；成章使用文字与剧情复核后的修订。 */
export async function POST() {
  return NextResponse.json(
    { error: "按体检扩写已退役；请使用成章或按复核报告修改润色。" },
    { status: 410 }
  );
}
