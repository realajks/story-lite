import { useState } from "react";
import { exportImportApi, type ImportPreviewResult } from "../api/client";

/**
 * 导入弹窗：选 zip → preview → 展示"将新增 / 将被覆盖" → 确认导入。
 */
export default function ImportDialog({
  onDone,
  onClose
}: {
  onDone: (msg: string) => void;
  onClose: () => void;
}) {
  const [phase, setPhase] = useState<"pick" | "preview">("pick");
  const [applying, setApplying] = useState(false);
  const [preview, setPreview] = useState<ImportPreviewResult | null>(null);
  const [error, setError] = useState("");

  const onFile = async (file: File | null) => {
    if (!file) return;
    setError("");
    try {
      const p = await exportImportApi.importPreview(file);
      setPreview(p);
      setPhase("preview");
    } catch (e) {
      setError((e as Error).message);
      setPhase("pick");
    }
  };

  const confirmImport = async (overwrite: boolean) => {
    if (!preview) return;
    setApplying(true);
    try {
      const r = await exportImportApi.importApply(preview.id, overwrite);
      const parts: string[] = [];
      if (r.imported.length) parts.push(`成功导入 ${r.imported.length} 个：${r.imported.map((i) => i.title).join("、")}`);
      if (r.skipped.length) parts.push(`跳过 ${r.skipped.length} 个同名（未覆盖）：${r.skipped.map((i) => i.title).join("、")}`);
      onDone(parts.join("；") || "导入完成");
      setPhase("pick");
      setPreview(null);
      setApplying(false);
    } catch (e) {
      setError((e as Error).message);
      setApplying(false);
    }
  };

  const cancel = () => {
    setPhase("pick");
    setPreview(null);
    setError("");
    onClose();
  };

  return (
    <div style={{ position: "fixed", inset: 0, background: "var(--modal-mask)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 200 }}>
      <div className="card" style={{ width: 560, maxWidth: "92vw" }}>
        {phase === "pick" && (
          <>
            <div className="card-title">导入项目（zip）</div>
            <div className="card-sub">
              支持「全部导出」或「单项目导出」生成的压缩包。压缩包内每个项目一个文件夹（stories/&lt;项目名&gt;/）。
              <br />
              同名项目导入时会提示并覆盖（新覆盖旧）。
            </div>
            <label className="field">
              <span className="label">选择 zip 文件</span>
              <input
                type="file"
                accept=".zip,application/zip"
                onChange={(e) => void onFile(e.target.files?.[0] ?? null)}
              />
            </label>
            {error && <div className="notice error">{error}</div>}
            <div style={{ display: "flex", gap: 10, justifyContent: "flex-end" }}>
              <button className="btn" onClick={cancel}>关闭</button>
            </div>
          </>
        )}

        {phase === "preview" && preview && (
          <>
            <div className="card-title">导入预览</div>
            {preview.conflicts.length > 0 && (
              <div className="notice warn">
                ⚠️ 以下 {preview.conflicts.length} 个项目与现有项目同名，<strong>导入后会覆盖现有数据</strong>：
                <div style={{ marginTop: 6 }}>
                  {preview.conflicts.map((c) => <span key={c.folder} className="tag cross">{c.title}</span>)}
                </div>
              </div>
            )}
            {preview.newProjects.length > 0 && (
              <div className="notice success">
                将新增 {preview.newProjects.length} 个项目：
                <div style={{ marginTop: 6 }}>
                  {preview.newProjects.map((c) => <span key={c.folder} className="tag">{c.title}</span>)}
                </div>
              </div>
            )}
            {preview.conflicts.length === 0 && preview.newProjects.length === 0 && (
              <div className="notice error">压缩包里没有可导入的项目。</div>
            )}
            {error && <div className="notice error">{error}</div>}
            <div style={{ display: "flex", gap: 10, justifyContent: "flex-end", marginTop: 12 }}>
              <button className="btn" onClick={cancel} disabled={applying}>取消</button>
              {preview.conflicts.length === 0 ? (
                <button
                  className="btn primary"
                  onClick={() => void confirmImport(false)}
                  disabled={applying}
                >
                  {applying ? "导入中…" : "✓ 确认导入"}
                </button>
              ) : (
                <>
                  <button
                    className="btn"
                    onClick={() => void confirmImport(false)}
                    disabled={applying}
                  >
                    {applying ? "导入中…" : "跳过同名，只导入新增"}
                  </button>
                  <button
                    className="btn danger"
                    onClick={() => void confirmImport(true)}
                    disabled={applying}
                  >
                    {applying ? "导入中…" : `覆盖 ${preview.conflicts.length} 个同名并导入`}
                  </button>
                </>
              )}
            </div>
          </>
        )}

        {applying && (
          <div className="empty"><span className="spinner" />正在导入…</div>
        )}
      </div>
    </div>
  );
}
