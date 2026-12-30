"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { ShotMapView } from "../types";

/**
 * 读取当前章正文的“段落→分镜”映射。
 * - 现有映射有效：直接用；
 * - 缺失/过期且 auto=true：自动调用一次映射（固定 chapterOutline 工作流）；
 * - 作者改正文后：调用方应隐藏颜色；需要时手动 refresh(true) 重新标注。
 */
export function useShotMap(
  chapterId: string,
  opts: { enabled?: boolean; auto?: boolean; refreshKey?: string | number } = {}
) {
  const { enabled = true, auto = true, refreshKey = 0 } = opts;
  const [view, setView] = useState<ShotMapView | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const seqRef = useRef(0);

  const load = useCallback(async (force = false) => {
    if (!enabled) {
      seqRef.current += 1;
      setView(null);
      setLoading(false);
      setError("");
      return;
    }
    const seq = ++seqRef.current;
    setLoading(true);
    try {
      const res = await fetch(`/api/chapters/${chapterId}/shot-map`);
      const data = await res.json().catch(() => null) as ShotMapView | { error?: string } | null;
      if (!res.ok || !data || "error" in data) {
        throw new Error((data && "error" in data && data.error) || "读取重头戏段落映射失败");
      }
      let next = data as ShotMapView;
      if (force || (auto && (next.can_generate || next.stale))) {
        const post = await fetch(`/api/chapters/${chapterId}/shot-map`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(force ? { force: true } : {})
        });
        const mapped = await post.json().catch(() => null) as ShotMapView | { error?: string } | null;
        if (!post.ok || !mapped || "error" in mapped) {
          throw new Error((mapped && "error" in mapped && mapped.error) || "生成重头戏段落映射失败");
        }
        next = mapped as ShotMapView;
      }
      if (seq !== seqRef.current) return;
      setView(next);
      setError("");
    } catch (e) {
      if (seq !== seqRef.current) return;
      setError((e as Error).message || "读取重头戏段落映射失败");
    } finally {
      if (seq === seqRef.current) setLoading(false);
    }
  }, [chapterId, enabled, auto]);

  useEffect(() => {
    void load(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chapterId, enabled, auto, refreshKey]);

  return {
    view,
    loading,
    error,
    refresh: () => load(true)
  };
}
