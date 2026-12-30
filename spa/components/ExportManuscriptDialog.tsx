"use client";

import { useEffect, useState } from "react";
import { manuscriptApi } from "../api/client";

interface Stats {
  title: string;
  totalChapters: number;
  written: number;
  locked: number;
  words: number;
}

/**
 * 导出正文（整本成稿）：选择范围与格式，直接下载 txt / md。
 * 与「导出项目(zip)」的区别：这里给人读、可投稿；zip 是备份/迁移。
 */
export default function ExportManuscriptDialog({
  storyId,
  storyTitle,
  onClose
}: {
  storyId: string;
  storyTitle: string;
  onClose: () => void;
}) {
  const [stats, setStats] = useState<Stats | null>(null);
  const [scope, setScope] = useState<"written" | "locked">("written");
  const [format, setFormat] = useState<"txt" | "md">("txt");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let alive = true;
    void manuscriptApi
      .stats(storyId)
      .then((s) => { if (alive) setStats(s); })
      .catch((e) => { if (alive) setError((e as Error).message); });
    return () => { alive = false; };
  }, [storyId]);

  const noContent = stats && stats.written === 0;
  const noLocked = stats && stats.locked === 0;

  const doExport = async () => {
    setBusy(true);
    setError("");
    try {
      await manuscriptApi.download(storyId, scope, format);
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      style={{ position: "fixed", inset: 0, background: "var(--modal-mask)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 200 }}
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="card" style={{ width: 520, maxWidth: "92vw" }} onClick={(e) => e.stopPropagation()}>
        <div className="card-title">📖 导出正文</div>
        <div className="card-sub">
          《{storyTitle || "未命名故事"}》的成稿正文，按卷 → 章顺序导出，适合通读、投稿或交给外部工具排版。
          空章节会自动跳过；这与「导出项目(zip)」不同，zip 是给备份/迁移用的。
        </div>

        {stats && (
          <div className="ed-stat" style={{ marginBottom: 12 }}>
            共 {stats.totalChapters} 章 · 已写 {stats.written} 章 · 正文锁 {stats.locked} 章 · 约 {stats.words.toLocaleString()} 字
          </div>
        )}

        <label className="field">
          <span className="label">导出范围</span>
          <span style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 4 }}>
            <input type="radio" name="ms-scope" checked={scope === "written"} onChange={() => setScope("written")} />
            全部已写章节（{stats ? stats.written : "…"} 章）
          </span>
          <span style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <input
              type="radio"
              name="ms-scope"
              checked={scope === "locked"}
              disabled={Boolean(noLocked)}
              onChange={() => setScope("locked")}
            />
            仅正文锁（定稿）（{stats ? stats.locked : "…"} 章）
            {noLocked && <span className="ed-stat">—— 还没有正文锁章节</span>}
          </span>
        </label>

        <label className="field">
          <span className="label">文件格式</span>
          <span style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 4 }}>
            <input type="radio" name="ms-format" checked={format === "txt"} onChange={() => setFormat("txt")} />
            TXT 纯文本（段首缩进两格，通用）
          </span>
          <span style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <input type="radio" name="ms-format" checked={format === "md"} onChange={() => setFormat("md")} />
            Markdown（卷/章用标题层级，方便再排版）
          </span>
        </label>

        {noContent && <div className="notice warn">这本书还没有任何正文，先去写或成章后再导出。</div>}
        {error && <div className="notice error">{error}</div>}

        <div style={{ display: "flex", gap: 10, justifyContent: "flex-end", marginTop: 12 }}>
          <button className="btn" onClick={onClose} disabled={busy}>取消</button>
          <button className="btn primary" onClick={() => void doExport()} disabled={busy || Boolean(noContent) || (scope === "locked" && Boolean(noLocked))}>
            {busy ? "导出中…" : "下载"}
          </button>
        </div>
      </div>
    </div>
  );
}
