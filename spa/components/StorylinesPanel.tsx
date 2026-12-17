import { useEffect, useState } from "react";
import { storylineApi, type StorylineInput } from "../api/client";
import type { Storyline } from "../types";

const KIND_CLS: Record<string, string> = { 主线: "confirmed", 支线: "faint", 暗线: "draft" };

/**
 * 🧵 故事管理 · 全局面板（跟踪统计 + 管理）：
 * 故事线定义在 故事信息页（贯穿全书/范围线）与 卷总纲页（本卷线）建立；本面板不做建线主入口，
 * 只负责：事件流/进度统计展示、状态切换（进行中/已收束/搁置）、活跃卷范围调整、删除清理。
 * 建线请去：故事信息（贯穿/跨卷线）或 卷总纲（本卷线）。
 */
export default function StorylinesPanel({ storyId }: { storyId: string }) {
  const [lines, setLines] = useState<Storyline[]>([]);
  const [loading, setLoading] = useState(true);
  const [msg, setMsg] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<StorylineInput & { charactersText: string; volFrom: string; volTo: string; volToMode: "endless" | "custom" }>({
    name: "", kind: "主线", desc: "", charactersText: "", goal: "", volFrom: "1", volTo: "", volToMode: "endless"
  });

  const load = async () => {
    setLoading(true);
    setMsg("");
    try {
      const r = await storylineApi.list(storyId);
      setLines(r.storylines);
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { void load(); }, [storyId]);

  const openEdit = (s: Storyline) => {
    setForm({
      name: s.name, kind: s.kind, desc: s.desc,
      charactersText: (s.characters ?? []).join("、"), goal: s.goal,
      volFrom: String(s.vol_from ?? 1),
      volTo: s.vol_to === null || s.vol_to === undefined ? "" : String(s.vol_to),
      volToMode: s.vol_to === null || s.vol_to === undefined ? "endless" : "custom"
    });
    setEditingId(s.id);
  };

  const payload = (): StorylineInput => {
    const from = Math.max(1, Math.round(Number(form.volFrom) || 1));
    const toRaw = form.volToMode === "custom" ? (form.volTo ?? "").trim() : "";
    const to = toRaw ? Math.max(from, Math.round(Number(toRaw) || from)) : null;
    return {
      name: (form.name ?? "").trim(),
      kind: form.kind,
      desc: (form.desc ?? "").trim(),
      goal: (form.goal ?? "").trim(),
      characters: (form.charactersText ?? "").split(/[、,，\s]+/).map((x) => x.trim()).filter(Boolean),
      vol_from: from,
      vol_to: to
    };
  };

  const saveEdit = async () => {
    if (!editingId) return;
    try {
      await storylineApi.patch(editingId, payload());
      setEditingId(null);
      await load();
    } catch (e) {
      setMsg((e as Error).message);
    }
  };

  const setStateOf = async (s: Storyline, state: "进行中" | "已收束" | "搁置") => {
    try {
      await storylineApi.patch(s.id, { state });
      await load();
    } catch (e) {
      setMsg((e as Error).message);
    }
  };

  const removeOne = async (s: Storyline) => {
    if (!window.confirm(`删除故事线「${s.name}」？\n将同时删除它的全部推进记录（事件流）。卷/章/剧情点上已标注引用会失效（不追溯清理）。\n若只是这条线走完了，建议改为「已收束」而不是删除。`)) return;
    try {
      await storylineApi.remove(s.id);
      await load();
    } catch (e) {
      setMsg((e as Error).message);
    }
  };

  const rangeText = (s: Storyline): string => {
    const from = s.vol_from && s.vol_from > 0 ? s.vol_from : 1;
    if (s.vol_to === null || s.vol_to === undefined) return from <= 1 ? "贯穿全书" : `第${from}卷起`;
    if (from === s.vol_to) return `仅第${from}卷`;
    return `第${from}–${s.vol_to}卷`;
  };

  const sortedEvents = (s: Storyline) =>
    [...(s.events ?? [])].sort((a, b) => (a.vol_no - b.vol_no) || (a.chapter_no - b.chapter_no) || (a.updated_at - b.updated_at));

  const inputRow = () => (
    <div className="card" style={{ border: "1px solid var(--accent)" }}>
      <div className="card-title">编辑故事线</div>
      <div className="row">
        <label className="field">
          <span className="label">线名 *</span>
          <input type="text" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="如：女主复仇线 / 帝国暗线 / 情爱纠葛线" />
        </label>
        <label className="field">
          <span className="label">类型</span>
          <select value={form.kind ?? "主线"} onChange={(e) => setForm({ ...form, kind: e.target.value as "主线" | "支线" })}>
            <option value="主线">主线（承载核心目标，每章推进）</option>
            <option value="支线">支线（隔章推进，交汇做高潮）</option>
          </select>
        </label>
      </div>
      <label className="field">
        <span className="label">一句话定位</span>
        <input type="text" value={form.desc} onChange={(e) => setForm({ ...form, desc: e.target.value })} placeholder="这条线的核心张力或悬念问题（读者视角在钓什么胃口）。例：父亲苏长河究竟是罪人还是受害者，真相与感情的拉扯。别写剧情过程——过程交给事件流与规划自动累积"/>
      </label>
      <div className="row">
        <label className="field">
          <span className="label">参与角色（顿号分隔）</span>
          <input type="text" value={form.charactersText} onChange={(e) => setForm({ ...form, charactersText: e.target.value })} placeholder="如：白瑶、景元" />
        </label>
        <label className="field">
          <span className="label">线目标 / 终点（可选）</span>
          <input type="text" value={form.goal} onChange={(e) => setForm({ ...form, goal: e.target.value })} placeholder="这条线的终点/收束点（AI 判定线何时收束的依据）。例：真相大白，苏长河被诬陷。背景细节请放「设定与红线」"/>
        </label>
      </div>
      <div className="row">
        <label className="field">
          <span className="label">活跃起始卷</span>
          <input type="number" min={1} value={form.volFrom} onChange={(e) => setForm({ ...form, volFrom: e.target.value })} />
        </label>
        <label className="field">
          <span className="label">活跃结束（没建卷纲前选「延伸到最后」即可，以后可回来改）</span>
          <select value={form.volToMode} onChange={(e) => setForm({ ...form, volToMode: e.target.value as "endless" | "custom" })}>
            <option value="endless">延伸到最后（贯穿/默认）</option>
            <option value="custom">在指定卷结束…</option>
          </select>
          {form.volToMode === "custom" && (
            <input type="number" min={Math.max(1, Number(form.volFrom) || 1)} value={form.volTo}
              onChange={(e) => setForm({ ...form, volTo: e.target.value })}
              placeholder={`到第几卷结束（≥ ${Math.max(1, Number(form.volFrom) || 1)}）`}
              style={{ marginTop: 6 }} />
          )}
        </label>
      </div>
      <div style={{ display: "flex", gap: 10 }}>
        <button className="btn sm primary" onClick={() => void saveEdit()}>保存修改</button>
        <button className="btn sm" onClick={() => setEditingId(null)}>取消</button>
      </div>
    </div>
  );

  return (
    <div>
      {msg && <div className="notice info">{msg}</div>}
      <div className="card" style={{ background: "transparent", border: "none", boxShadow: "none", padding: 0 }}>
        <div className="card-sub" style={{ marginBottom: 12 }}>
          本面板负责<b>跟踪统计与管理</b>：查看每条线的事件流（哪卷哪章推进到什么）、切换状态（进行中/已收束/搁置）、
          调整活跃卷范围（贯穿全书 / 仅某卷 / 第 X–Y 卷）与删除。
          <b>新建线的入口</b>：贯穿全书或多卷的线 → <b>故事信息</b>页；只在本卷推进的短线 → 该<b>卷总纲</b>页。
          主线连续多章无推进会在生成章节细纲时提示；重建卷纲/章目会自动清理作废的推进记录与限定范围的线。
        </div>
        <div className="card-sub" style={{ marginBottom: 8 }}>
          {lines.length === 0
            ? "还没有故事线。新建入口：<b>故事信息</b>页建贯穿全书/跨卷的线，<b>卷总纲</b>页建本卷的线。"
            : "新建线的入口：故事信息页（贯穿/跨卷线）· 卷总纲页（本卷线）。本面板只管跟踪统计与管理。"}
        </div>
      </div>

      {loading ? <div className="empty"><span className="spinner" />加载中…</div> : null}

      {editingId && inputRow()}

      {lines.map((s) => {
        const mainCount = lines.filter((x) => x.kind === "主线").length;
        const lastEv = sortedEvents(s).slice(-1)[0];
        return (
          <div key={s.id} className="card" style={{ marginBottom: 10 }}>
            <div className="card-title" style={{ fontSize: 14 }}>
              <span className={`badge ${KIND_CLS[s.kind] ?? "faint"}`}>{s.kind}</span>
              {" "}{s.name}
              <span className="tag" style={{ marginLeft: 4 }}>{rangeText(s)}</span>
              <span style={{ flex: 1 }} />
              <select
                className="ed-input" style={{ width: "auto", padding: "2px 6px", fontSize: 12 }}
                value={s.state}
                title="线状态（已收束/搁置的线不再进断档检查与自动推进建议）"
                onChange={(e) => void setStateOf(s, e.target.value as "进行中" | "已收束" | "搁置")}
              >
                <option value="进行中">进行中</option>
                <option value="已收束">已收束</option>
                <option value="搁置">搁置</option>
              </select>
              <button className="btn sm" style={{ marginLeft: 6 }} onClick={() => openEdit(s)}>✏️</button>
              <button className="btn sm" style={{ marginLeft: 4 }} onClick={() => void removeOne(s)}>🗑️</button>
            </div>
            {s.desc && <div style={{ fontSize: 13, color: "var(--text)", marginTop: 4 }}>{s.desc}</div>}
            <div className="card-sub" style={{ marginTop: 4 }}>
              {s.characters?.length ? <>参与角色：{s.characters.join("、")}</> : null}
              {s.goal ? (s.characters?.length ? "　·　" : "") + <>线目标：{s.goal}</> : null}
            </div>
            <div className="card-sub" style={{ marginTop: 6 }}>
              {s.kind === "主线" && mainCount > 1 ? <span style={{ color: "var(--warn, #c98a00)" }}>⚠️ 多条主线——建议只留一条承载核心目标，其余标为支线。 </span> : null}
              {s.events?.length
                ? <>已推进 {s.events.length} 章{lastEv ? ` · 最近：第${lastEv.vol_no}卷·第${lastEv.chapter_no}章《${lastEv.chapter_title || "?"}》` : ""}</>
                : s.state === "进行中" ? <span style={{ color: "var(--text-dim)" }}>尚未开始推进（生成章节细纲后会自动打底）</span> : null}
            </div>
            {s.events?.length > 0 && (
              <details style={{ marginTop: 8 }}>
                <summary style={{ cursor: "pointer", fontSize: 13, color: "var(--text-dim)" }}>📜 事件流（{s.events.length} 条推进记录）</summary>
                <div style={{ marginTop: 8, maxHeight: 320, overflowY: "auto" }}>
                  {sortedEvents(s).map((e, i) => (
                    <div key={i} style={{ display: "flex", gap: 8, fontSize: 12.5, padding: "5px 0", borderBottom: "1px dashed var(--border)" }}>
                      <span style={{ whiteSpace: "nowrap", color: "var(--text-dim)" }}>
                        第{e.vol_no}卷 · 第{e.chapter_no}章
                      </span>
                      <span style={{ flex: 1 }}>
                        <span style={{ color: "var(--text)" }}>{e.summary || "（无摘要）"}</span>
                        <span style={{ color: "var(--text-faint)", marginLeft: 6 }}>
                          《{e.chapter_title || "?"}》{e.source === "prose" ? "· 正文归纳" : "· 细纲打底"}
                        </span>
                      </span>
                    </div>
                  ))}
                </div>
              </details>
            )}
          </div>
        );
      })}
    </div>
  );
}
