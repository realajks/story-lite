import { useEffect, useState } from "react";
import { storylineApi, type StorylineInput } from "../api/client";
import type { Storyline } from "../types";

/**
 * 🧵 故事线 · 轻量管理（嵌在故事信息页 / 卷总纲页）
 *
 * 模型（用户确认 v0.3）：
 * - 故事级（volumeNo=undefined）：建线时**不设起止卷**——故事级线=贯穿全书，自动带到每一卷；
 *   线在哪卷收束，由**卷总纲页**在规划到那一卷时决定。
 * - 卷级（volumeNo=N）：建"本卷线"（从第 N 卷开始），并可对每条本卷活跃线做**收束控制**：
 *   「本卷收束」= 该线到第 N 卷结束（此后卷不再活跃）；也可随时改回延伸。
 * - 高级范围调整（把线改成"第 X–Y 卷"等）去侧栏「🧵 故事管理」全局面板。
 * 事件流/进度统计也在全局面板。
 */
export default function StorylineMini({
  storyId,
  volumeNo
}: {
  storyId: string;
  volumeNo?: number;
}) {
  const [lines, setLines] = useState<Storyline[]>([]);
  const [cards, setCards] = useState<Set<string>>(new Set());
  const [msg, setMsg] = useState("");
  const [adding, setAdding] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<{
    name: string; kind: "主线" | "支线"; desc: string; charactersText: string; goal: string;
    volTo: string; volToMode: "endless" | "here" | "custom";
  }>({
    name: "", kind: "主线", desc: "", charactersText: "", goal: "",
    volTo: "", volToMode: "endless"
  });

  const load = async () => {
    setMsg("");
    try {
      const r = await storylineApi.list(storyId);
      setLines(r.storylines);
    } catch (e) {
      setMsg((e as Error).message);
    }
  };
  useEffect(() => { void load(); }, [storyId]);
  useEffect(() => {
    void fetch(`/api/characters/story/${storyId}`).then((r) => r.json()).then((d) => {
      setCards(new Set(((d?.characters ?? []) as { name?: string }[]).map((c) => (c.name || "").trim()).filter(Boolean)));
    }).catch(() => setCards(new Set()));
  }, [storyId]);

  /** 本视图可见的线：故事级=只显示故事级线（卷内短线去卷总纲/全局面板管理）；卷级=活跃于该卷的线 */
  const visible = volumeNo === undefined
    ? lines.filter((s) => (s.vol_from ?? 1) <= 1)
    : lines.filter((s) => (s.vol_from ?? 1) <= volumeNo && (s.vol_to === null || s.vol_to === undefined || s.vol_to >= volumeNo));

  const rangeText = (s: { vol_from?: number; vol_to?: number | null }): string => {
    const from = s.vol_from && s.vol_from > 0 ? s.vol_from : 1;
    if (s.vol_to === null || s.vol_to === undefined) return from <= 1 ? "贯穿全书" : `第${from}卷起`;
    if (from === s.vol_to) return `仅第${from}卷`;
    return `第${from}–${s.vol_to}卷`;
  };

  const defaultForm = (): typeof form => ({
    name: "", kind: volumeNo === undefined ? "主线" : "支线", desc: "", charactersText: "", goal: "",
    volTo: "", volToMode: volumeNo === undefined ? "endless" : "endless"
  });

  const openNew = () => { setForm(defaultForm()); setAdding(true); setEditingId(null); };

  /** 编辑：回填基础字段 + 结束状态（不动起始卷——起始只由"新建于第几卷"决定） */
  const openEdit = (s: Storyline) => {
    const toNull = s.vol_to === null || s.vol_to === undefined;
    setForm({
      name: s.name, kind: s.kind, desc: s.desc,
      charactersText: (s.characters ?? []).join("、"), goal: s.goal,
      volTo: toNull ? "" : String(s.vol_to),
      volToMode: toNull ? "endless" : (volumeNo !== undefined && s.vol_to === volumeNo ? "here" : "custom")
    });
    setEditingId(s.id); setAdding(false);
  };

  /** 新建 payload：故事级=贯穿(1→null)；卷级=从本卷起 + 结束选择 */
  const payloadNew = (): StorylineInput => {
    const base = {
      name: form.name.trim(),
      kind: form.kind,
      desc: form.desc.trim(),
      goal: form.goal.trim(),
      characters: form.charactersText.split(/[、,，\s]+/).map((x) => x.trim()).filter(Boolean)
    };
    if (volumeNo === undefined) {
      return { ...base, vol_from: 1, vol_to: null }; // 故事级 = 贯穿，自动带到每一卷
    }
    const from = volumeNo;
    const to = resolveEnd(from, form);
    return { ...base, vol_from: from, vol_to: to };
  };

  /** 编辑 payload：只更新内容与结束卷（起始卷不动，避免把故事级线误改成卷内线） */
  const payloadEdit = (): StorylineInput => {
    const base = {
      name: form.name.trim(),
      kind: form.kind,
      desc: form.desc.trim(),
      goal: form.goal.trim(),
      characters: form.charactersText.split(/[、,，\s]+/).map((x) => x.trim()).filter(Boolean)
    };
    if (volumeNo === undefined) return base; // 故事级：范围由卷层决定，这里不碰
    return { ...base, vol_to: resolveEnd(volumeNo, form) };
  };

  const resolveEnd = (from: number, f: typeof form): number | null => {
    if (f.volToMode === "here") return from;                       // 本卷收束
    if (f.volToMode === "custom") {
      const raw = (f.volTo ?? "").trim();
      return raw ? Math.max(from, Math.round(Number(raw) || from)) : null;
    }
    return null;                                                   // endless：延伸到最后
  };

  const save = async () => {
    if (!form.name.trim()) { setMsg("请给这条故事线起个名字。"); return; }
    try {
      if (editingId) {
        await storylineApi.patch(editingId, payloadEdit());
        setMsg(volumeNo === undefined ? "已保存。" : "已保存。线在哪收束由本卷与后续卷规划时决定。");
      } else {
        await storylineApi.add(storyId, payloadNew());
        setMsg(volumeNo === undefined
          ? "已新建（贯穿全书，自动带到每一卷）。规划到某卷时若想让它收束，到该卷总纲页点「本卷收束」。"
          : `已新建本卷故事线（第 ${volumeNo} 卷起${form.volToMode === "here" ? "，本卷收束" : form.volToMode === "custom" ? `，到第 ${form.volTo} 卷` : "，延伸到最后"}）。生成章节细纲时会按线推演。`);
      }
      setAdding(false); setEditingId(null);
      await load();
    } catch (e) {
      setMsg((e as Error).message);
    }
  };

  /** 行内收束控制：把线设为"第 volumeNo 卷收束"或改回"延伸到最后" */
  const setEndHere = async (s: Storyline) => {
    if (volumeNo === undefined) return;
    const willEndHere = s.vol_to === null || s.vol_to === undefined || (s.vol_to as number) > volumeNo;
    const to = willEndHere ? volumeNo : null;
    try {
      await storylineApi.patch(s.id, { vol_to: to });
      if (editingId === s.id) { setEditingId(null); setAdding(false); }
      setMsg(willEndHere
        ? `「${s.name}」已设为在第 ${volumeNo} 卷收束——之后章节细纲不再要求推进它（要反悔点「延伸到最后」）。`
        : `「${s.name}」已改回延伸到最后（跨卷继续推进）。`);
      await load();
    } catch (e) {
      setMsg((e as Error).message);
    }
  };

  const removeOne = async (s: Storyline) => {
    if (!window.confirm(`删除故事线「${s.name}」（${rangeText(s)}）？\n将同时删除其全部推进记录。`)) return;
    try {
      await storylineApi.remove(s.id);
      await load();
    } catch (e) {
      setMsg((e as Error).message);
    }
  };

  const fieldRow = () => (
    <div className="row">
      <label className="field">
        <span className="label">线名 *</span>
        <input type="text" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="如：女主身世复仇线" />
      </label>
      <label className="field">
        <span className="label">类型</span>
        <select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value as "主线" | "支线" })}>
          <option value="主线">主线（承载核心目标）</option>
          <option value="支线">支线（隔章推进、交汇做高潮）</option>
        </select>
      </label>
    </div>
  );

  const descGoalRow = (placeholders: boolean) => (
    <>
      <label className="field">
        <span className="label">一句话定位</span>
        <input type="text" value={form.desc} onChange={(e) => setForm({ ...form, desc: e.target.value })}
          placeholder={placeholders ? "这条线的核心张力或悬念问题（读者视角在钓什么胃口）。例：父亲苏长河究竟是罪人还是受害者，真相与感情的拉扯。别写剧情过程——过程交给事件流与规划自动累积" : ""} />
      </label>
      <div className="row">
        <label className="field">
          <span className="label">参与角色（顿号分隔，可选）</span>
          <input type="text" value={form.charactersText} onChange={(e) => setForm({ ...form, charactersText: e.target.value })} />
        </label>
        <label className="field">
          <span className="label">线目标（可选）</span>
          <input type="text" value={form.goal} onChange={(e) => setForm({ ...form, goal: e.target.value })}
            placeholder={placeholders ? "这条线的终点/收束点（AI 判定线何时收束的依据）。例：真相大白，苏长河被诬陷。背景细节请放「设定与红线」" : ""} />
        </label>
      </div>
    </>
  );

  /** 卷级才有的"结束"选择（故事级不设——贯穿并带到所有卷，收束在卷层决定） */
  const endControl = () => {
    if (volumeNo === undefined) {
      return (
        <div className="card-sub" style={{ marginTop: 0 }}>
          💡 故事级故事线 = 贯穿全书，会自动带到每一卷参与规划；不在此设起始/结束。
          想让它在某一卷收束？规划到该卷时，在<b>卷总纲页</b>的这条线上点「本卷收束」。改更精细的范围（第 X–Y 卷）去侧栏「🧵 故事管理」全局面板。
        </div>
      );
    }
    return (
      <>
        <div className="row">
          <label className="field" style={{ flex: 1 }}>
            <span className="label">起始</span>
            <input type="text" value={`第 ${volumeNo} 卷`} disabled />
          </label>
          <label className="field" style={{ flex: 1 }}>
            <span className="label">结束</span>
            <select value={form.volToMode} onChange={(e) => setForm({ ...form, volToMode: e.target.value as "endless" | "here" | "custom" })}>
              <option value="endless">延伸到最后（默认）</option>
              <option value="here">在本卷收束（第 {volumeNo} 卷结束）</option>
              <option value="custom">在指定卷结束…</option>
            </select>
          </label>
        </div>
        {form.volToMode === "custom" && (
          <input type="number" min={volumeNo} value={form.volTo}
            onChange={(e) => setForm({ ...form, volTo: e.target.value })}
            placeholder={`到第几卷结束（≥ ${volumeNo}）`} style={{ marginTop: 6 }} />
        )}
        {editingId === null && (
          <div className="card-sub" style={{ marginTop: 4 }}>
            还没想好到哪结束？保持「延伸到最后」即可——规划到那一卷时再决定收束。
          </div>
        )}
      </>
    );
  };

  return (
    <div>
      {msg && <div className="notice info" style={{ marginBottom: 8 }}>{msg}</div>}
      <div style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 8, flexWrap: "wrap" }}>
        <button className="btn sm primary" onClick={openNew} disabled={adding || !!editingId}>
          ＋ {volumeNo === undefined ? "新建故事线（贯穿全书）" : `新建本卷故事线（第 ${volumeNo} 卷起）`}
        </button>
        {volumeNo !== undefined && visible.length === 0 && (
          <span style={{ fontSize: 12, color: "var(--text-dim)" }}>
            本卷还没有活跃的故事线：故事级贯穿线会自动出现在这里；也可新建本卷短线。
          </span>
        )}
      </div>

      {(adding || editingId) && (
        <div className="card" style={{ border: "1px solid var(--accent)", marginBottom: 10 }}>
          <div className="card-title">
            {adding
              ? (volumeNo === undefined ? "新建故事线（贯穿全书）" : `新建本卷故事线 · 第 ${volumeNo} 卷起`)
              : "编辑故事线"}
          </div>
          {fieldRow()}
          {descGoalRow(true)}
          {endControl()}
          <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
            <button className="btn sm primary" onClick={() => void save()}>保存</button>
            <button className="btn sm" onClick={() => { setAdding(false); setEditingId(null); }}>取消</button>
          </div>
        </div>
      )}

      {visible.length === 0 && !adding && !editingId && (
        <div className="card-sub" style={{ marginBottom: 8 }}>
          {volumeNo === undefined
            ? "还没有故事线。新建一条（贯穿全书，自动带到每一卷）；它在哪里收束，由各卷总纲页在规划时决定。"
            : "本卷还没有活跃的故事线——生成章节细纲时不会有多线要求。"}
        </div>
      )}

      {visible.map((s) => (
        <div key={s.id} className="card" style={{ padding: "8px 12px", marginBottom: 8 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <span className={`badge ${s.kind === "主线" ? "confirmed" : "faint"}`}>{s.kind === "主线" ? "⭐主线" : "🌿支线"}</span>
            <b>{s.name}</b>
            <span className="tag">{rangeText(s)}</span>
            {s.state !== "进行中" && <span className="tag draft">{s.state}</span>}
            <span style={{ flex: 1 }} />
            {volumeNo !== undefined && (
              <>
                {s.vol_to === null || s.vol_to === undefined || (s.vol_to as number) > volumeNo ? (
                  <button className="btn sm ghost" title="规划到本卷时决定：这条线到第 X 卷结束后不再推进（之后章节细纲不再要求它）" onClick={() => void setEndHere(s)}>
                    🛑 本卷收束
                  </button>
                ) : (
                  <button className="btn sm ghost" title="改回跨卷继续推进" onClick={() => void setEndHere(s)}>
                    ↩ 延伸到最后
                  </button>
                )}
              </>
            )}
            <button className="btn sm ghost" onClick={() => openEdit(s)}>改</button>
            <button className="btn sm danger" onClick={() => void removeOne(s)}>删</button>
          </div>
          {s.desc && <div style={{ fontSize: 13, marginTop: 4 }}>{s.desc}</div>}
          {(s.characters?.length || s.goal) && (
            <div className="card-sub" style={{ marginTop: 2 }}>
              {s.characters?.length ? (
                <>参与：{s.characters.map((n, i) => {
                  const ok = cards.has((n || "").trim());
                  return <span key={i}>{i > 0 ? "、" : ""}{n}{!ok && <span style={{ color: "var(--danger, #c0392b)" }} title="尚未在角色管理建立角色卡——AI 生成时会按名字保守推定，建议先补卡">⚠</span>}</span>;
                })}</>
              ) : null}
              {s.goal ? (s.characters?.length ? " · " : "") + `目标：${s.goal}` : null}
            </div>
          )}
          {volumeNo !== undefined && (s.vol_to === volumeNo) && (
            <div className="card-sub" style={{ marginTop: 4, color: "var(--text-dim)" }}>
              本卷推进到卷末即收束——生成后续章节细纲时不再要求推进它。
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
