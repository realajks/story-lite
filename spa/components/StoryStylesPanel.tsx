"use client";

import { useCallback, useEffect, useState } from "react";

interface Props {
  storyId: string;
}

export default function StoryStylesPanel({ storyId }: Props) {
  const [copies, setCopies] = useState<string[]>([]);
  const [disabled, setDisabled] = useState<string[]>([]);
  const [library, setLibrary] = useState<string[]>([]);
  const [diffs, setDiffs] = useState<string[]>([]);
  const [def, setDef] = useState("默认文风");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState("");
  // 编辑故事级文风副本
  const [editName, setEditName] = useState<string | null>(null);
  const [editContent, setEditContent] = useState("");
  const [editBusy, setEditBusy] = useState(false);
  const [editMsg, setEditMsg] = useState("");

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/stories/${storyId}/styles`);
      const d = await res.json();
      setCopies(d.story ?? []);
      setDisabled(d.disabled ?? []);
      setLibrary(d.library ?? []);
      setDiffs(d.diffs ?? []);
      setDef(d.default ?? "默认文风");
    } catch (e) {
      setMsg((e as Error).message);
    }
  }, [storyId]);

  useEffect(() => { void load(); }, [load]);

  const missing = library.filter((n) => !copies.includes(n));

  const sync = async () => {
    setBusy("sync");
    await fetch(`/api/stories/${storyId}/styles/sync`, { method: "POST" });
    await load();
    setBusy("");
  };

  /** 从总库覆盖更新（names 缺省 = 全部有差异的副本） */
  const pull = async (names?: string[]) => {
    const targets = names && names.length ? names : diffs;
    if (targets.length === 0) return;
    if (!window.confirm(
      `用总库当前内容覆盖本故事的「${targets.join("、")}」？\n\n故事副本上的手动修改/风格学习写回会被总库版本替换（总库文件不受影响）。`
    )) return;
    setBusy("pull");
    try {
      const res = await fetch(`/api/stories/${storyId}/styles/pull`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ names: targets })
      });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error ?? "更新失败");
      setMsg(`已从总库更新：${d.updated?.join("、") || "（无变化）"}`);
      await load();
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy("");
    }
  };

  const toggle = async (name: string, enabled: boolean) => {
    setBusy(name);
    try {
      const res = await fetch(`/api/stories/${storyId}/styles/${encodeURIComponent(name)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled })
      });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error ?? "操作失败");
      setMsg("");
      await load();
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy("");
    }
  };

  /** 打开编辑：读取故事级副本内容 */
  const openEdit = async (name: string) => {
    setEditMsg("");
    setEditName(name);
    setEditContent("");
    try {
      const res = await fetch(`/api/stories/${storyId}/styles/${encodeURIComponent(name)}`);
      const d = await res.json();
      if (!res.ok) throw new Error(d.error ?? "读取失败");
      setEditContent(d.content ?? "");
    } catch (e) {
      setEditMsg((e as Error).message);
    }
  };

  /** 保存故事级副本（仅本故事生效，写前自动备份 vN） */
  const saveEdit = async () => {
    if (!editName) return;
    setEditBusy(true);
    setEditMsg("");
    try {
      const res = await fetch(`/api/stories/${storyId}/styles/${encodeURIComponent(editName)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: editContent })
      });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error ?? "保存失败");
      setMsg(`「${editName}」已保存（本故事 v${d.version ?? "?"}，旧版已备份）。此修改只影响本故事。`);
      setEditName(null);
      await load();
    } catch (e) {
      setEditMsg((e as Error).message);
    } finally {
      setEditBusy(false);
    }
  };

  return (
    <div>
      <div className="card-sub" style={{ marginBottom: 8 }}>
        每个故事都有一份独立副本：点「✏️ 编辑」直接改<b>本故事</b>的这份（写前自动备份，只影响本故事，适合不同故事的不同细节）；点「⬇️ 从总库更新」把总库新版拉过来覆盖；开关控制是否在本故事启用（停用不参与写作，副本仍在）。
      </div>
      {msg && <div className={`notice ${msg.includes("已从总库") ? "success" : "error"}`} style={{ marginBottom: 6 }}>{msg}</div>}
      {diffs.length > 0 && (
        <div className="notice warn" style={{ marginBottom: 8 }}>
          ⚠️ 总库已更新 {diffs.length} 个文风（本故事副本还是旧版）：{diffs.join("、")}
          <div style={{ marginTop: 6 }}>
            <button className="btn sm primary" onClick={() => void pull()} disabled={busy === "pull"} title="用总库当前内容覆盖下列故事副本（副本上的本地修改会被替换）">
              {busy === "pull" ? "更新中…" : `⬇️ 全部从总库覆盖更新（${diffs.length}）`}
            </button>
          </div>
        </div>
      )}
      <div style={{ display: "flex", flexDirection: "column", gap: 8, marginBottom: 12 }}>
        {copies.map((n) => {
          const off = disabled.includes(n);
          const isDef = n === def;
          const outDated = diffs.includes(n);
          return (
            <div key={n} className={`tpl-row${off ? " off" : ""}`}>
              <span className="tpl-chip-name">
                📄 {n}
                {isDef && <span className="ed-stat">（默认）</span>}
                {outDated && <span className="ed-stat" style={{ color: "var(--accent)" }}>⚠️ 总库有新版本</span>}
              </span>
              <span style={{ flex: 1 }} />
              <button className="btn sm" onClick={() => void openEdit(n)} disabled={busy === "pull" || busy === n} title="直接修改本故事的这份文风（只影响本故事，不影响总库和其他故事）">✏️ 编辑</button>
              {outDated && (
                <button className="btn sm" onClick={() => void pull([n])} disabled={busy === "pull"}>⬇️ 从总库更新</button>
              )}
              <label className="switch" style={{ marginLeft: 8 }}>
                <input
                  type="checkbox"
                  checked={!off}
                  disabled={isDef || busy === n}
                  onChange={(e) => void toggle(n, e.target.checked)}
                />
                <span className="track" />
              </label>
              <span className="ed-stat" style={{ width: 28, textAlign: "right" }}>{isDef ? "默认" : off ? "停用" : "启用"}</span>
            </div>
          );
        })}
        {copies.length === 0 && <div className="ed-stat">本故事还没有文风副本。</div>}
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        {missing.length > 0 ? (
          <>
            <span className="ed-stat">总库新增、本故事还没有：{missing.join("、")}</span>
            <button className="btn sm primary" onClick={() => void sync()} disabled={busy === "sync"}>⇄ 同步补齐</button>
          </>
        ) : (
          <button className="btn sm" onClick={() => void sync()} disabled={busy === "sync"}>⇄ 同步（检查总库新增）</button>
        )}
      </div>
      <div className="ed-stat" style={{ marginTop: 10, fontSize: 11 }}>
        写正文时在编辑器「文风」下拉选启用的模板；「默认文风」不可停用。
      </div>

      {/* 编辑故事级文风副本 */}
      {editName && (
        <div className="modal-mask">
          <div className="sticker-modal skill-modal" onClick={(e) => e.stopPropagation()}>
            <div className="sticker-modal-head">✏️ 编辑本故事文风 · {editName}</div>
            <div className="ed-stat" style={{ marginBottom: 6 }}>
              只修改本故事的这份副本，不影响总库与其他故事；保存前自动备份为 backup/{editName}-vN.md，可恢复。
              <br />
              建议结构：# 作者语言习惯 → # 细纲类型写法（按 10 个细纲标签各配写法）→ # 风格规则。
            </div>
            {editMsg && <div className="notice error" style={{ marginBottom: 6, fontSize: 12 }}>{editMsg}</div>}
            <textarea
              className="ed-input"
              rows={16}
              value={editContent}
              onChange={(e) => setEditContent(e.target.value)}
              style={{ width: "100%", boxSizing: "border-box", resize: "vertical", fontFamily: "var(--mono)", fontSize: 12, lineHeight: 1.6 }}
            />
            <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
              <button className="btn sm primary" disabled={editBusy} onClick={() => void saveEdit()}>
                {editBusy ? "保存中…" : "保存"}
              </button>
              <button className="btn sm" onClick={() => setEditName(null)}>关闭</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
