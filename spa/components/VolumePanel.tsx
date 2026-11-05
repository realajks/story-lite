import { useEffect, useState } from "react";
import { outlineApi, settingsApi, storylineApi } from "../api/client";
import PlanAskModal from "./PlanAskModal";
import StorylineMini from "./StorylineMini";
import { useJobs, jobBusy } from "../hooks/useJobs";
import type { Chapter, OutlineTree, Story, Storyline, Volume } from "../types";

export default function VolumePanel({
  story,
  tree,
  volumeId,
  onChanged,
  onOpenChapter,
  onOpenEdit
}: {
  story: Story;
  tree: OutlineTree;
  volumeId: string;
  onChanged: () => Promise<void>;
  onOpenChapter: (chapterId: string) => void;
  onOpenEdit?: (chapterId: string) => void;
}) {
  const volumes = tree.volumes ?? [];
  const vol = volumes.find((v) => v.id === volumeId);

  const [form, setForm] = useState<{ title: string; theme: string; summary: string; chapterWord: string; volumeWord: string; chapterCount: string }>({
    title: vol?.title ?? "",
    theme: vol?.theme ?? "",
    summary: vol?.summary ?? "",
    chapterWord: vol?.chapter_word_target ? String(vol.chapter_word_target) : "3000",
    volumeWord: vol?.word_target ? String(vol.word_target) : "",
    chapterCount: vol?.chapter_count ? String(vol.chapter_count) : ""
  });
  /** 故事线（本卷聚焦线候选；null=未加载） */
  const [storylines, setStorylines] = useState<Storyline[]>([]);
  useEffect(() => {
    void storylineApi.list(story.id).then((r) => setStorylines(r.storylines)).catch(() => setStorylines([]));
  }, [story.id]);
  // 切卷时重置表单
  useEffect(() => {
    setForm({
      title: vol?.title ?? "",
      theme: vol?.theme ?? "",
      summary: vol?.summary ?? "",
      chapterWord: vol?.chapter_word_target ? String(vol.chapter_word_target) : "3000",
      volumeWord: vol?.word_target ? String(vol.word_target) : "",
      chapterCount: vol?.chapter_count ? String(vol.chapter_count) : ""
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vol?.id]);
  const [saving, setSaving] = useState<"save" | "regen" | null>(null);
  const jobs = useJobs();
  const busyPlan = jobBusy(jobs, { storyId: story.id }); // 同故事规划类任务在跑
  const busyThisVol = jobBusy(jobs, { storyId: story.id, volumeId: vol?.id ?? "" }); // 本卷任务在跑
  const [msg, setMsg] = useState<{ kind: "info" | "error" | "success" | "warn"; text: string } | null>(null);
  const [askOpen, setAskOpen] = useState(false);
  const [regenIntent, setRegenIntent] = useState<string | undefined>(undefined);
  // 生成前问答总开关（默认开）
  const [planAsk, setPlanAsk] = useState(true);
  useEffect(() => { void settingsApi.get().then((s) => setPlanAsk(s.planAsk !== false)).catch(() => { /* ignore */ }); }, []);
  /** 点「生成章纲」：本卷已有旧章先确认作废 → 问答开着弹问答、关着直接重生成 */
  const clickRegen = async () => {
    const hasOldChapters = (vol?.chapters.length ?? 0) > 0;
    if (hasOldChapters && !window.confirm(
      "重新生成章纲会把本卷现有章节全部作废。\n\n" +
      "· 章级便签（灵感）将提升到故事级，不会丢失（卷级便签保留）\n" +
      "· 旧章伏笔、角色经历将删除（随旧章剧情作废）\n" +
      "· 旧正文/细纲仍留档可回滚\n\n" +
      "确定重新生成本卷章纲？"
    )) return;
    let ask = true;
    try { const s = await settingsApi.get(); ask = s.planAsk !== false; setPlanAsk(ask); } catch { /* 保持现状 */ }
    if (ask) setAskOpen(true);
    else { setRegenIntent(undefined); void save("regen"); }
  };
  const [editingChapter, setEditingChapter] = useState<Chapter | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [createForm, setCreateForm] = useState({ title: "", attributes: "", summary: "", goEdit: false, insertBefore: "" });
  const [editForm, setEditForm] = useState<{ title: string; summary: string; attributes: string; word_target: number }>({
    title: "", summary: "", attributes: "", word_target: 3000
  });

  if (!vol) return <div className="empty">卷不存在，请返回大纲总览。</div>;

  const chapters = vol.chapters ?? [];
  const isFirstVol = vol.vol_no === 1;

  const save = async (mode: "save" | "regen") => {
    setSaving(mode);
    setMsg(null);
    try {
      const cw = Number(form.chapterWord);
      const vw = Math.round(Number(form.volumeWord));
      const cc = Math.round(Number(form.chapterCount));
      await outlineApi.updateVolume(vol.id, {
        title: form.title,
        theme: form.theme,
        summary: form.summary,
        chapter_word_target: Number.isFinite(cw) && cw > 0 ? cw : undefined,
        word_target: form.volumeWord.trim() && Number.isFinite(vw) && vw > 0 ? vw : undefined,
        chapter_count: form.chapterCount.trim() && Number.isFinite(cc) && cc > 0 ? cc : undefined
      });
      if (mode === "regen") {
        const r = await outlineApi.regenerateVolume(vol.id, regenIntent);
        setMsg({
          kind: "success",
          text: `第 ${r.result.vol_no} 卷章纲已按你的想法与修改后的卷总纲生成（${r.result.chapters_count} 章）。当前为草稿：可直接修改单章，或再次点「生成章纲」重来。`
        });
      } else {
        setMsg({ kind: "success", text: "卷总纲已保存。" });
      }
      await onChanged();
    } catch (e) {
      setMsg({ kind: "error", text: (e as Error).message });
    } finally {
      setSaving(null);
    }
  };

  const openChapterEdit = (ch: Chapter) => {
    setEditingChapter(ch);
    setEditForm({
      title: ch.title,
      summary: ch.summary,
      attributes: ch.attributes.join("、"),
      word_target: ch.word_target
    });
  };

  const saveChapter = async () => {
    if (!editingChapter) return;
    try {
      await outlineApi.updateChapter(editingChapter.id, {
        title: editForm.title,
        summary: editForm.summary,
        attributes: editForm.attributes.split(/[、,，\s]+/).filter(Boolean),
        word_target: Number(editForm.word_target) || 3000
      });
      setEditingChapter(null);
      setMsg({ kind: "success", text: "章节已保存。" });
      await onChanged();
    } catch (e) {
      setMsg({ kind: "error", text: (e as Error).message });
    }
  };

  const removeChapter = async (ch: Chapter) => {
    const label = `第${ch.chapter_no}章${ch.title ? "《" + ch.title + "》" : ""}`;
    if (!window.confirm(`删除章节 ${label}？\n\n章目录会整体留档（正文/细纲可找回）；章下便签将移到故事级；该章埋设且未回收的伏笔将标记为「搁置」。`)) return;
    try {
      const r = await outlineApi.deleteChapter(ch.id);
      const extras = [
        typeof r.notesMoved === "number" && r.notesMoved > 0 ? `${r.notesMoved} 张便签移至故事级` : "",
        typeof r.foreshadowsShelved === "number" && r.foreshadowsShelved > 0 ? `${r.foreshadowsShelved} 个伏笔已搁置` : ""
      ].filter(Boolean).join("；");
      setMsg({ kind: "success", text: `已删除 ${label}（目录已留档）${extras ? "。" + extras : ""}` });
      await onChanged();
    } catch (e) {
      setMsg({ kind: "error", text: (e as Error).message });
    }
  };

  const createChapter = async () => {
    if (!createForm.title.trim()) { setMsg({ kind: "error", text: "请填写章名" }); return; }
    try {
      const r = await outlineApi.addChapter(story.id, {
        volumeId: vol.id,
        title: createForm.title,
        attributes: createForm.attributes.split(/[、,，\s]+/).filter(Boolean),
        summary: createForm.summary,
        word_target: vol.chapter_word_target ?? undefined,
        before_chapter_no: createForm.insertBefore ? Number(createForm.insertBefore) : undefined
      });
      setCreateOpen(false);
      setCreateForm({ title: "", attributes: "", summary: "", goEdit: false, insertBefore: "" });
      setMsg({ kind: "success", text: `已新建章节：${createForm.title}（第 ${r.chapter.chapter_no} 章）` });
      await onChanged();
      if (createForm.goEdit && onOpenEdit) onOpenEdit(r.chapter.id);
    } catch (e) {
      setMsg({ kind: "error", text: (e as Error).message });
    }
  };

  const removeVolume = async () => {
    const label = `第 ${vol.vol_no} 卷${vol.title ? "《" + vol.title + "》" : ""}`;
    const chapterCount = vol.chapters.length;
    const lastNote = chapterCount === 0 ? "" : `（含 ${chapterCount} 章）`;
    if (!window.confirm(`删除 ${label} 整卷${lastNote}？\n\n整卷目录会留档（各章正文/细纲可找回）；卷级与卷内章便签将移到故事级；未回收的伏笔标记为「搁置」；若这是最后一卷，故事将回到「可生成大纲」状态。`)) return;
    try {
      const r = await outlineApi.deleteVolume(vol.id);
      const extras = [
        typeof r.notesMoved === "number" && r.notesMoved > 0 ? `${r.notesMoved} 张便签移至故事级` : "",
        typeof r.foreshadowsShelved === "number" && r.foreshadowsShelved > 0 ? `${r.foreshadowsShelved} 个伏笔已搁置` : ""
      ].filter(Boolean).join("；");
      setMsg({ kind: "success", text: `已删除 ${label}（目录已留档）${extras ? "。" + extras : ""}` });
      await onChanged();
    } catch (e) {
      setMsg({ kind: "error", text: (e as Error).message });
    }
  };

  return (
    <div>
      {msg && <div className={`notice ${msg.kind}`}>{msg.text}</div>}

      {askOpen && (
        <PlanAskModal
          storyId={story.id}
          kind="volume"
          volumeId={vol.id}
          title="本卷章纲"
          onDone={(intent) => {
            setAskOpen(false);
            setRegenIntent(intent ?? undefined);
            void save("regen");
          }}
          onClose={() => setAskOpen(false)}
        />
      )}

      <div className="card">
        <div className="card-title">
          <span>第 {vol.vol_no} 卷 · 卷总纲</span>
          {chapters.length > 0 && (
            <span className={`badge ${vol.status === "confirmed" ? "confirmed" : "draft"}`}>
              {vol.status === "confirmed" ? "已确认" : "草稿"}
            </span>
          )}
          <span style={{ flex: 1 }} />
          <button
            className="btn sm danger"
            title="删除整卷（目录留档可回滚；便签提升故事级；未收伏笔搁置）"
            onClick={() => void removeVolume()}
          >🗑 删除本卷</button>
        </div>
        <div className="card-sub">
          {isFirstVol
            ? "本卷是全书第一卷：第一章开篇紧凑、信息量大；最后一章收尾迅速、不拖泥带水。"
            : "本卷是后续卷：开篇承接上一卷，卷内完成一个完整故事（起承转合闭环），卷末给下一卷留钩子。"}
          <br />
          编辑卷名 / 卷主题 / 卷总纲（本卷剧情梗概）后，点「生成章纲」——AI 会先问你对本卷的想法（也可跳过），再按新总纲生成章节。
          <br />
          可选：填「本卷总字数」与「计划章数」让 AI 按你的规划展开（每卷章号独立：本卷从第 1 章起，与其他卷无关）。
        </div>

        <label className="field">
          <span className="label">卷名</span>
          <input
            type="text"
            value={form.title}
            onChange={(e) => setForm({ ...form, title: e.target.value })}
            placeholder="例如：风起云涌"
          />
        </label>
        <label className="field">
          <span className="label">本卷章节默认字数（每章目标；AI 展开/重生成本卷章节时使用）</span>
          <input
            type="number"
            min={500}
            step={100}
            value={form.chapterWord}
            onChange={(e) => setForm((f) => ({ ...f, chapterWord: e.target.value }))}
            placeholder="3000"
          />
        </label>
        {story.architecture !== "chapters" && (
          <div className="row">
            <label className="field">
              <span className="label">本卷总目标字数（可选；生成章纲时按此把握本卷规模）</span>
              <input
                type="number"
                min={1000}
                step={1000}
                value={form.volumeWord}
                onChange={(e) => setForm((f) => ({ ...f, volumeWord: e.target.value }))}
                placeholder="留空 = 不设（AI 按每章字数推算）"
              />
            </label>
            <label className="field">
              <span className="label">本卷计划章数（可选；生成章纲时优先按此展开，可 ±1）</span>
              <input
                type="number"
                min={1}
                max={80}
                value={form.chapterCount}
                onChange={(e) => setForm((f) => ({ ...f, chapterCount: e.target.value }))}
                placeholder="留空 = AI 按卷规模自定"
              />
            </label>
          </div>
        )}
        {story.mode !== "simple" && (
          <div className="card" style={{ background: "transparent", border: "1px dashed var(--border)", boxShadow: "none", padding: "10px 12px", marginBottom: 4 }}>
            <div className="card-title" style={{ fontSize: 13, marginBottom: 6 }}>🧵 本卷故事线（章纲按线推演；贯穿主线默认覆盖本卷）</div>
            <StorylineMini storyId={story.id} volumeNo={vol.vol_no} />
          </div>
        )}
        <label className="field">
          <span className="label">卷主题（完成哪个故事阶段）</span>
          <input
            type="text"
            value={form.theme}
            onChange={(e) => setForm({ ...form, theme: e.target.value })}
            placeholder="例如：主角入世历练，结识伙伴"
          />
        </label>
        <label className="field">
          <span className="label">📖 卷总纲（本卷剧情梗概，AI 以此为据展开章节）</span>
          <textarea
            value={form.summary}
            onChange={(e) => setForm({ ...form, summary: e.target.value })}
            placeholder="写清本卷从哪开始、到哪结束、经历哪些关键剧情，AI 会严格按此生成章纲"
            style={{ minHeight: 120 }}
          />
        </label>
        <div style={{ display: "flex", gap: 10 }}>
          <button className="btn" onClick={() => save("save")} disabled={saving !== null}>
            {saving === "save" ? "保存中…" : "仅保存总纲"}
          </button>
          <button className="btn primary" onClick={() => void clickRegen()} disabled={saving !== null || busyPlan || busyThisVol} title={busyPlan || busyThisVol ? "有 AI 任务正在进行中，请等待完成后再生成" : planAsk ? "先问你对本卷核心冲突/起合/高潮的想法（可跳过），再按当前卷总纲生成本卷章纲；旧章节目录自动留档可回滚" : "问答已关闭：直接按当前卷总纲重新生成章纲；旧章节目录自动留档可回滚"}>
            {saving === "regen" || busyThisVol ? "AI 生成中…" : planAsk ? "⚡ 生成章纲（先问我的想法）" : "⚡ 直接生成章纲"}
          </button>
        </div>
      </div>

      {chapters.length === 0 ? (
        <div className="card">
          <div className="card-title">
            本卷章节
            <span style={{ flex: 1 }} />
            <button className="btn sm primary" onClick={() => setCreateOpen(true)}>＋ 手动新建章节</button>
          </div>
          <div className="empty">
            本卷尚未展开章节。编辑上方卷总纲后点「生成章纲」，AI 会先问你对本卷核心冲突 / 起合 / 高潮的想法，再生成章纲（AI 按需展开，也可手动新建章节）。
          </div>
        </div>
      ) : (
        <div className="card">
          <div className="card-title">
            本卷章节（第 {vol.chapter_from}–{vol.chapter_to} 章 · {chapters.length} 章）
            <span style={{ flex: 1 }} />
            <button className="btn sm primary" onClick={() => setCreateOpen(true)}>＋ 手动新建章节</button>
          </div>
          {chapters.map((ch) => (
            <div
              key={ch.id}
              className="chapter-card card"
              style={{ marginBottom: 10, cursor: "pointer" }}
              onClick={() => onOpenChapter(ch.id)}
            >
              <div className="head">
                <span className="ch-no">第 {ch.chapter_no} 章</span>
                <span className="ch-title">{ch.title || "未命名章"}</span>
                <span className={`badge ${ch.status}`}>{ch.status === "confirmed" ? "已确认" : "草稿"}</span>
                {ch.locked && <span className="badge confirmed" title="已锁定定稿：重生成章纲时本章保留，后续规划以已写内容为准">🔒 定稿</span>}
                <button
                  className="btn sm ghost"
                  onClick={(e) => { e.stopPropagation(); openChapterEdit(ch); }}
                >编辑</button>
                <button
                  className="btn sm danger"
                  title="删除本章（目录留档可回滚）"
                  onClick={(e) => { e.stopPropagation(); void removeChapter(ch); }}
                >删除</button>
              </div>
              <div className="summary">{ch.summary || "（AI 未生成概括，点击编辑补充）"}</div>
              {ch.attributes.length > 0 && (
                <div className="attrs">
                  {ch.attributes.map((a) => <span key={a} className="tag">{a}</span>)}
                </div>
              )}
              {(ch.lines?.length ?? 0) > 0 && (
                <div className="attrs" style={{ marginTop: 4 }}>
                  {ch.lines!.map((id) => {
                    const sl = storylines.find((x) => x.id === id);
                    if (!sl) return null;
                    return <span key={id} className={`tag ${sl.kind === "主线" ? "" : "draft"}`} title={sl.kind === "主线" ? "主线 · 本章推进" : "支线 · 本章推进"}>{sl.kind === "主线" ? "⭐" : "🌿"} {sl.name}</span>;
                  })}
                </div>
              )}
              <div className="meta" style={{ marginTop: 6, fontSize: 12, color: "var(--text-faint)" }}>
                目标字数 ≈ {ch.word_target} 字 · 点击进入细纲
              </div>
            </div>
          ))}
        </div>
      )}

      {/* 新建章节弹层 */}
      {createOpen && (
        <div style={{ position: "fixed", inset: 0, background: "var(--modal-mask)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 100 }}>
          <div className="card" style={{ width: 560, maxWidth: "92vw" }}>
            <div className="card-title">＋ 手动新建章节 · 第 {vol.vol_no} 卷</div>
            <div className="card-sub">章号将自动接在当前最大章号之后；创建后可立即进入正文编辑。</div>
            <label className="field">
              <span className="label">章名（必填）</span>
              <input type="text" value={createForm.title} onChange={(e) => setCreateForm((f) => ({ ...f, title: e.target.value }))} placeholder="如：风起云涌" />
            </label>
            <label className="field">
              <span className="label">属性标签（可选，顿号分隔：开端、铺垫、高潮…）</span>
              <input type="text" value={createForm.attributes} onChange={(e) => setCreateForm((f) => ({ ...f, attributes: e.target.value }))} />
            </label>
            <label className="field">
              <span className="label">章节概要（可选）</span>
              <textarea className="ed-input" rows={3} value={createForm.summary} onChange={(e) => setCreateForm((f) => ({ ...f, summary: e.target.value }))} />
            </label>
            {chapters.length > 0 && (
              <label className="field">
                <span className="label">插入位置（可选）</span>
                <select className="ed-input" value={createForm.insertBefore} onChange={(e) => setCreateForm((f) => ({ ...f, insertBefore: e.target.value }))}>
                  <option value="">卷末（追加到末尾）</option>
                  {chapters.map((c) => (
                    <option key={c.id} value={String(c.chapter_no)}>第 {c.chapter_no} 章《{c.title || "未命名章"}》之前</option>
                  ))}
                </select>
              </label>
            )}
            <label className="field" style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <input type="checkbox" style={{ width: "auto" }} checked={createForm.goEdit} onChange={(e) => setCreateForm((f) => ({ ...f, goEdit: e.target.checked }))} />
              <span className="label" style={{ margin: 0 }}>创建后立即进入正文编辑</span>
            </label>
            <div style={{ display: "flex", gap: 10, justifyContent: "flex-end" }}>
              <button className="btn" onClick={() => setCreateOpen(false)}>取消</button>
              <button className="btn primary" onClick={() => void createChapter()}>创建</button>
            </div>
          </div>
        </div>
      )}

      {/* 编辑章弹层 */}
      {editingChapter && (
        <div style={{ position: "fixed", inset: 0, background: "var(--modal-mask)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 100 }}>
          <div className="card" style={{ width: 560, maxWidth: "92vw" }}>
            <div className="card-title">编辑章节 · 第 {editingChapter.chapter_no} 章</div>
            <label className="field">
              <span className="label">章名</span>
              <input type="text" value={editForm.title} onChange={(e) => setEditForm({ ...editForm, title: e.target.value })} />
            </label>
            <label className="field">
              <span className="label">属性标签（用顿号分隔，可多个，如：开端、铺垫、高潮）</span>
              <input type="text" value={editForm.attributes} onChange={(e) => setEditForm({ ...editForm, attributes: e.target.value })} />
            </label>
            <label className="field">
              <span className="label">本章剧情概括</span>
              <textarea value={editForm.summary} onChange={(e) => setEditForm({ ...editForm, summary: e.target.value })} />
            </label>
            <label className="field">
              <span className="label">目标字数</span>
              <input type="number" value={editForm.word_target} onChange={(e) => setEditForm({ ...editForm, word_target: Number(e.target.value) })} />
            </label>
            <div style={{ display: "flex", gap: 10, justifyContent: "flex-end" }}>
              <button className="btn" onClick={() => setEditingChapter(null)}>取消</button>
              <button className="btn primary" onClick={saveChapter}>保存</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
