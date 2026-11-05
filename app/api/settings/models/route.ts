import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";

/**
 * 拉取某 OpenAI 兼容服务（本地 LM Studio/Ollama/llama.cpp 等）可用的模型列表。
 * 走服务端发起 GET {baseUrl}/models，避免浏览器 CORS 与 Key 泄露；
 * 支持 OpenAI 兼容标准返回 { data: [{ id }] }，也兼容个别返回 { models: [...] } 的实现。
 */
export async function POST(req: NextRequest) {
  let body: { baseUrl: string; apiKey?: string };
  try {
    body = z
      .object({ baseUrl: z.string().min(1), apiKey: z.string().optional() })
      .parse(await req.json());
  } catch {
    return NextResponse.json({ error: "参数错误：需要 baseUrl" }, { status: 400 });
  }
  const base = body.baseUrl.trim().replace(/\/+$/, "");
  if (!/^https?:\/\//i.test(base)) {
    return NextResponse.json({ error: "Base URL 需以 http:// 或 https:// 开头" }, { status: 400 });
  }
  try {
    const res = await fetch(`${base}/models`, {
      method: "GET",
      headers: body.apiKey?.trim() ? { Authorization: `Bearer ${body.apiKey.trim()}` } : undefined,
      signal: AbortSignal.timeout(15000)
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      return NextResponse.json(
        { error: `模型列表请求失败 HTTP ${res.status}：${text.slice(0, 300)}` },
        { status: 502 }
      );
    }
    const data = (await res.json()) as {
      data?: { id?: string }[];
      models?: string[] | { id?: string }[];
    };
    const list: string[] = Array.isArray(data?.data)
      ? data.data.map((m) => m?.id).filter((x): x is string => Boolean(x))
      : Array.isArray(data?.models)
        ? data.models.map((m) => (typeof m === "string" ? m : m?.id)).filter((x): x is string => Boolean(x))
        : [];
    const unique = [...new Set(list)];
    if (unique.length === 0) {
      return NextResponse.json(
        { error: "端点可达但未返回可用模型（响应里没有 data[].id / models 列表）" },
        { status: 422 }
      );
    }
    return NextResponse.json({ models: unique });
  } catch (e) {
    return NextResponse.json(
      { error: `无法连接模型服务：${(e as Error).message}` },
      { status: 502 }
    );
  }
}
