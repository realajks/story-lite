import { useState } from "react";
import type { Chapter, ChapterPlan } from "../types";
import { chapterPlanApi } from "../api/client";
import { planFromDoc, planToDoc } from "../textDocs";

/**
 * 章纲/事件只用一整段文本编辑：文本框里是完整草稿（【章纲】、【事件】等），
 * 保存时解析回原来的结构化字段，AI/成章仍按事件表工作。
 */
export default function PlanEditor({
  chapter,
  onClose,
  onSaved
}: {
  chapter: Chapter;
  onClose: () => void;
  onSaved: (plan: ChapterPlan, warnings: string[]) => void;
}) {
  const base: ChapterPlan = chapter.plan
    ? JSON.parse(JSON.stringify(chapter.plan))
    : { summary: "", events: [], target_words: chapter.word_target || 3000 };
  const [doc, setDoc] = useState(() => planToDoc(base));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const save = async () => {
    setErr("");
    const parsed = planFromDoc(doc, base);
    if (parsed.errors.length) { setErr(parsed.errors.join("\n")); return; }
    setBusy(true);
    try {
      const r = await chapterPlanApi.save(chapter.id, parsed.plan);
      onSaved(r.plan, r.warnings ?? []);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ position: "fixed", inset: 0, background: "var(--modal-mask)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 110 }}>
      <div className="card" style={{ width: 860, maxWidth: "96vw", maxHeight: "90vh", overflow: "auto" }}>
        <div className="card-title">
          🧭 章纲 / 事件 · 第 {chapter.chapter_no} 章《{chapter.title || "未命名"}》
          <span style={{ flex: 1 }} />
          <button className="btn sm ghost" onClick={onClose} disabled={busy}>关闭</button>
        </div>
        <div className="card-sub">
          整段修改即可：只写“发生什么 / 什么变了”，不写台词和镜头；目标章纲 120–180 字、事件 5–8 条、重点 1–2 条。
          保留【】字段标题；事件按 <code>1. [重点] 事项</code> 编号，每条可续写地点/在场/视角/目标/阻挡/代价/回报/物件/中点。
        </div>

        <label className="field">
          <span className="label">完整章纲（文本）</span>
          <textarea
            className="ed-input"
            rows={26}
            value={doc}
            onChange={(e) => setDoc(e.target.value)}
            style={{ minHeight: 520, lineHeight: 1.65, fontSize: 13 }}
            spellCheck={false}
          />
        </label>

        {err && <div className="notice error" style={{ marginTop: 8, whiteSpace: "pre-line" }}>{err}</div>}

        <div style={{ display: "flex", gap: 10, marginTop: 12 }}>
          <button className="btn primary" onClick={() => void save()} disabled={busy}>{busy ? "保存中…" : "保存章纲"}</button>
          <button className="btn" onClick={onClose} disabled={busy}>取消</button>
        </div>
      </div>
    </div>
  );
}
