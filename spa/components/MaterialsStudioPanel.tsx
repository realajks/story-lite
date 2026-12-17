"use client";

import { useEffect, useRef, useState } from "react";
import { materialsApi } from "../api/client";
import type { AnalysisState, MaterialCategory, MaterialsIndex } from "../types";

const CAT: Record<string, string> = { idea: "创作思路", setting: "设定资料", characters: "人物设定", prose: "正文", other: "其它" };

export default function MaterialsStudioPanel({ storyId, onChanged }: { storyId: string; onChanged: () => Promise<void> }) {
  const [index, setIndex] = useState<MaterialsIndex>({ files: [], proseOrder: [] });
  const [analysis, setAnalysis] = useState<AnalysisState | null>(null);
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const [landing, setLanding] = useState(false);
  const [paste, setPaste] = useState("");
  const [pasteCat, setPasteCat] = useState<MaterialCategory>("idea");
  const [upCat, setUpCat] = useState<MaterialCategory>("prose");
  const [landed, setLanded] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const pollTimer = useRef<ReturnType<typeof setInterval> | null>(null);

  const load = async () => {
    try {
      const [idx, an] = await Promise.all([materialsApi.list(storyId), materialsApi.analysis(storyId)]);
      setIndex(idx);
      setAnalysis(an.analysis);
    } catch (e) {
      setMsg((e as Error).message);
    }
  };

  useEffect(() => { void load(); }, [storyId]);
  useEffect(() => () => { if (pollTimer.current) clearInterval(pollTimer.current); }, []);

  const poll = () => {
    if (pollTimer.current) clearInterval(pollTimer.current);
    pollTimer.current = setInterval(async () => {
      try {
        const an = await materialsApi.analysis(storyId);
        setAnalysis(an.analysis);
        if (an.analysis && (an.analysis.status === "done" || an.analysis.status === "error")) {
          if (pollTimer.current) clearInterval(pollTimer.current);
          setBusy(false);
        }
      } catch { /* ignore */ }
    }, 2000);
  };

  const addPaste = async () => {
    if (!paste.trim()) return;
    setBusy(true); setMsg("");
    try {
      await materialsApi.add(storyId, { name: `粘贴-${Date.now().toString(36).slice(-4)}`, content: paste, category: pasteCat, kind: "paste" });
      setPaste("");
      await load();
    } catch (e) { setMsg((e as Error).message); } finally { setBusy(false); }
  };

  const onUpload = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setBusy(true); setMsg("");
    try {
      const texts: { name: string; content: string; category: string }[] = [];
      for (const f of Array.from(files)) {
        const lower = f.name.toLowerCase();
        if (lower.endsWith(".docx")) {
          await materialsApi.uploadDocx(storyId, f);
        } else {
          texts.push({ name: f.name, content: await f.text(), category: upCat });
        }
      }
      if (texts.length) await materialsApi.addMany(storyId, texts);
      await load();
    } catch (e) { setMsg((e as Error).message); } finally { setBusy(false); }
  };

  const move = async (id: string, dir: -1 | 1) => {
    const arr = [...index.proseOrder];
    const i = arr.indexOf(id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= arr.length) return;
    [arr[i], arr[j]] = [arr[j], arr[i]];
    const r = await materialsApi.patch(storyId, { order: arr });
    setIndex(r.index);
  };

  const run = async (mode: "quick" | "faithful") => {
    setBusy(true); setMsg("");
    try {
      const an = await materialsApi.runAnalysis(storyId, mode);
      setAnalysis(an.analysis);
      poll();
    } catch (e) { setMsg((e as Error).message); setBusy(false); }
  };

  const doLand = async () => {
    setLanding(true); setMsg("");
    try {
      const r = await materialsApi.land(storyId);
      setLanded(true);
      const sum = `落库完成：新建 ${r.result.chaptersCreated} 章，正文写入 ${r.result.contentSaved} 处，新增角色 ${r.result.charactersAdded}，伏笔 ${r.result.foreshadowsAdded}，剧情点 ${r.result.flowPoints}。`;
      setMsg(r.result.notes.length ? sum + r.result.notes.join("；") : sum);
      await onChanged();
    } catch (e) { setMsg((e as Error).message); } finally { setLanding(false); }
  };

  const running = analysis?.status === "running";
  const done = analysis?.status === "done";
  const g = analysis?.global;

  return (
    <div>
      <h2 style={{ fontSize: 17, marginBottom: 6 }}>📥 资料起稿 · 分析工作台</h2>
      <div className="card-sub" style={{ fontSize: 12 }}>
        上传/粘贴你已有的正文与设定 → AI 分层分析（每章小块扫描 + 全局整合）→ 确认落库。分析使用独立的「资料分析」工作流模型，可在 AI 设置中单独指定。
        正文会作为你的「已确定正文」（可继续修改/润色）；未收伏笔/风格要点会留存供续写参照。
      </div>
      {msg && <div className="notice error">{msg}</div>}

      {/* 材料上传 */}
      <div className="card">
        <div className="card-title">① 材料
          <span style={{ flex: 1 }} />
          <select value={upCat} onChange={(e) => setUpCat(e.target.value as MaterialCategory)} title="上传文件的归类">
            {(Object.keys(CAT) as MaterialCategory[]).map((k) => <option key={k} value={k}>{CAT[k]}</option>)}
          </select>
          <button className="btn sm" disabled={busy} onClick={() => fileRef.current?.click()}>📁 上传文件（txt/md/docx，可多选）</button>
          <input ref={fileRef} type="file" multiple accept=".txt,.md,.docx" hidden onChange={(e) => { void onUpload(e.target.files); e.target.value = ""; }} />
        </div>
        <label className="field">
          <span className="label">或粘贴文本</span>
          <textarea className="ed-input" rows={4} value={paste} onChange={(e) => setPaste(e.target.value)} placeholder="粘贴创作思路 / 设定 / 正文（有章标题行会自动识别为章）…" />
        </label>
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <select value={pasteCat} onChange={(e) => setPasteCat(e.target.value as MaterialCategory)}>
            {(Object.keys(CAT) as MaterialCategory[]).map((k) => <option key={k} value={k}>{CAT[k]}</option>)}
          </select>
          <button className="btn sm primary" disabled={busy || !paste.trim()} onClick={() => void addPaste()}>＋ 加入材料</button>
        </div>
        {index.files.length > 0 && (
          <div style={{ marginTop: 10 }}>
            {index.files.map((f) => {
              const isProse = f.category === "prose";
              const pos = index.proseOrder.indexOf(f.id);
              return (
                <div key={f.id} style={{ display: "flex", alignItems: "center", gap: 8, padding: "5px 0", borderTop: "1px dashed var(--border)" }}>
                  <span className="sticker-tag">{CAT[f.category]}</span>
                  <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{f.name}</span>
                  <span className="ed-stat">{f.words} 字</span>
                  <select value={f.category} onChange={(e) => { void materialsApi.patch(storyId, { fileId: f.id, patch: { category: e.target.value as MaterialCategory } }).then((r) => setIndex(r.index)); }}>
                    {(Object.keys(CAT) as MaterialCategory[]).map((k) => <option key={k} value={k}>{CAT[k]}</option>)}
                  </select>
                  {isProse && (
                    <span style={{ display: "inline-flex", gap: 4 }}>
                      <button className="btn sm" disabled={pos <= 0} title="上移（章序）" onClick={() => void move(f.id, -1)}>↑</button>
                      <button className="btn sm" disabled={pos < 0 || pos >= index.proseOrder.length - 1} title="下移（章序）" onClick={() => void move(f.id, 1)}>↓</button>
                    </span>
                  )}
                  <button className="btn sm danger" onClick={() => { void materialsApi.remove(storyId, f.id).then((r) => setIndex(r.index)); }}>🗑</button>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* 分析 */}
      <div className="card">
        <div className="card-title">② AI 分层分析
          <span style={{ flex: 1 }} />
          <button className="btn sm" disabled={busy || index.files.length === 0} onClick={() => void run("quick")}>⚡ 快速分析</button>
          <button className="btn sm primary" disabled={busy || index.files.length === 0} onClick={() => void run("faithful")}>🧠 高保真分析（含剧情点/伏笔对应）</button>
          {analysis && analysis.status !== "idle" && <button className="btn sm" title="清空分析结果" onClick={() => { void materialsApi.resetAnalysis(storyId).then(() => { setAnalysis(null); setLanded(false); }); }}>↺ 重置</button>}
        </div>
        {running && <div className="notice info"><span className="spinner" />分析进行中：已处理 {analysis.units.filter((u) => u.status !== "pending").length}/{analysis.units.length} 个单元…（页面会自动刷新进度）</div>}
        {analysis?.error && <div className="notice error">{analysis.error}</div>}
        {analysis && (analysis.units.length > 0 || analysis.status !== "idle") && (
          <div style={{ marginTop: 8 }}>
            {analysis.units.map((u) => (
              <div key={u.no} style={{ display: "flex", alignItems: "center", gap: 8, padding: "3px 0", fontSize: 13 }}>
                <span className={`badge ${u.status === "ok" ? "confirmed" : u.status === "error" ? "" : "faint"}`}>{u.status === "ok" ? "✓" : u.status === "error" ? "✗" : "…"}</span>
                <span style={{ flex: 1 }}>单元{u.no}《{u.title}》</span>
                {u.status === "ok" && <span className="ed-stat">{u.summary.slice(0, 40)}{u.summary.length > 40 ? "…" : ""}</span>}
                {u.status === "error" && <span className="ed-stat" style={{ color: "var(--red)" }}>{u.error}</span>}
              </div>
            ))}
          </div>
        )}
        {done && g && (
          <div style={{ marginTop: 10, borderTop: "1px dashed var(--border)", paddingTop: 8 }}>
            <div className="card-title" style={{ fontSize: 14 }}>③ 分析结果（草稿）</div>
            {g.core_idea && <div><b>核心立意：</b>{g.core_idea}</div>}
            {g.genre_suggestion && <div style={{ marginTop: 4 }}><b>建议题材：</b>{g.genre_suggestion}</div>}
            {g.structure_note && <div style={{ marginTop: 4 }}><b>结构说明：</b>{g.structure_note}</div>}
            {(g.characters?.length ?? 0) > 0 && (
              <div style={{ marginTop: 6 }}><b>人物：</b>{g.characters!.map((c) => `${c.name}${c.role ? `（${c.role}）` : ""}`).join("、")}</div>
            )}
            {(g.foreshadows?.length ?? 0) > 0 && (
              <div style={{ marginTop: 6 }}>
                <b>伏笔对应（高保真）：</b>
                <ul style={{ margin: "4px 0 0 18px", fontSize: 13 }}>
                  {g.foreshadows!.map((f, i) => (
                    <li key={i}>{f.text} {f.resolved_unit ? `（已回收@单元${f.resolved_unit}）` : f.seeded_unit ? "（未收）" : ""}</li>
                  ))}
                </ul>
              </div>
            )}
            {(g.open_hooks?.length ?? 0) > 0 && (
              <div style={{ marginTop: 6 }}>
                <b>未收线索（续写要交代）：</b>
                <ul style={{ margin: "4px 0 0 18px", fontSize: 13 }}>{g.open_hooks!.map((h, i) => <li key={i}>{h}</li>)}</ul>
              </div>
            )}
            {g.style_notes && <div style={{ marginTop: 6 }}><b>风格要点：</b>{g.style_notes}</div>}
          </div>
        )}
      </div>

      {/* 落库 */}
      {done && (
        <div className="card">
          <div className="card-title">④ 确认落库</div>
          <div className="card-sub" style={{ fontSize: 12 }}>
            将按本故事架构把分析结果写入：正文→各章（user_version，之后仍可修改/润色）；角色→角色卡；伏笔→📌伏笔（高保真且有定位）；故事信息填空+分析摘要存档。
          </div>
          <button className="btn primary" disabled={landing || landed} onClick={() => void doLand()}>
            {landing ? "落库中…" : landed ? "✅ 已落库（可再次分析/调整后重落）" : "📦 确认落库"}
          </button>
        </div>
      )}
    </div>
  );
}
