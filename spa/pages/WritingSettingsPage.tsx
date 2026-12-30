"use client";

import { useCallback, useEffect, useState } from "react";

interface SkillInfo {
  name: string;
  label: string;
  size: number;
  requiredTokens: string[];
  requiredModes: string[];
}

const MAIN_ORDER = ["planner", "writer", "polisher", "review"];

const MAIN_HINT: Record<string, string> = {
  planner: "planner.md：大纲、卷纲、章纲、引导提问的主方法",
  writer: "writer.md：主成章、批量、旧版兜底的主方法；落笔纪律、交稿方式直接改这里",
  polisher: "polisher.md：润色与定稿归纳两个模式",
  review: "review.md：文字与剧情复核（含检测标准：评分权重/扫描词表；以及复核修订模式）",
};

export default function WritingSettingsPage() {
  const [skills, setSkills] = useState<SkillInfo[]>([]);
  const [skillsMsg, setSkillsMsg] = useState("");
  const [editSkill, setEditSkill] = useState<SkillInfo | null>(null);
  const [skillContent, setSkillContent] = useState("");
  const [skillMsg, setSkillMsg] = useState("");
  const [skillBusy, setSkillBusy] = useState(false);

  // 故事模板库
  const [gList, setGList] = useState<string[]>([]);
  const [gModal, setGModal] = useState<string | null>(null);
  const [gContent, setGContent] = useState("");
  const [gNewName, setGNewName] = useState("");
  const [gNewBase, setGNewBase] = useState("");
  const [gMsg, setGMsg] = useState("");
  const [gBusy, setGBusy] = useState(false);

  // 细纲方法论库
  const [mList, setMList] = useState<string[]>([]);
  const [mModal, setMModal] = useState<string | null>(null);
  const [mContent, setMContent] = useState("");
  const [mNewName, setMNewName] = useState("");
  const [mNewBase, setMNewBase] = useState("");
  const [mMsg, setMMsg] = useState("");
  const [mBusy, setMBusy] = useState(false);

  // 写作要求（原“文风库”）
  const [styleList, setStyleList] = useState<string[]>([]);
  const [styleDefault, setStyleDefault] = useState("默认写作要求");
  const [styleModal, setStyleModal] = useState<string | null>(null);
  const [styleContent, setStyleContent] = useState("");
  const [styleNewName, setStyleNewName] = useState("");
  const [styleNewBase, setStyleNewBase] = useState("");
  const [styleMsg, setStyleMsg] = useState("");
  const [styleBusy, setStyleBusy] = useState(false);

  // 文风润色要求（独立模板库，可从通用母版派生题材润色模板）
  const [polishList, setPolishList] = useState<string[]>([]);
  const [polishDefault, setPolishDefault] = useState("默认润色要求");
  const [polishModal, setPolishModal] = useState<string | null>(null);
  const [polishContent, setPolishContent] = useState("");
  const [polishNewName, setPolishNewName] = useState("");
  const [polishNewBase, setPolishNewBase] = useState("");
  const [polishMsg, setPolishMsg] = useState("");
  const [polishBusy, setPolishBusy] = useState(false);
  const [polishDelBusy, setPolishDelBusy] = useState("");

  // 去AI味提示词库（独立于润色 / 文字与剧情复核）
  const [deaiList, setDeaiList] = useState<string[]>([]);
  const [deaiDefault, setDeaiDefault] = useState("默认去AI味提示词");
  const [deaiModal, setDeaiModal] = useState<string | null>(null);
  const [deaiContent, setDeaiContent] = useState("");
  const [deaiNewName, setDeaiNewName] = useState("");
  const [deaiNewBase, setDeaiNewBase] = useState("");
  const [deaiMsg, setDeaiMsg] = useState("");
  const [deaiBusy, setDeaiBusy] = useState(false);
  const [deaiDelBusy, setDeaiDelBusy] = useState("");

  const refreshSkills = useCallback(async () => {
    try {
      const r = await fetch("/api/skills");
      const d = await r.json();
      setSkills(d.skills ?? []);
    } catch (e) {
      setSkillsMsg((e as Error).message);
    }
  }, []);

  useEffect(() => {
    void refreshSkills();
  }, [refreshSkills]);

  useEffect(() => {
    fetch("/api/genres").then((r) => r.json()).then((d) => setGList(d.genres ?? [])).catch(() => { /* ignore */ });
    fetch("/api/detail-methods").then((r) => r.json()).then((d) => setMList(d.methods ?? [])).catch(() => { /* ignore */ });
    fetch("/api/styles/templates").then((r) => r.json()).then((d) => {
      setStyleList(d.templates ?? []);
      if (d.default) setStyleDefault(d.default);
    }).catch(() => { /* ignore */ });
    fetch("/api/styles/polish-templates").then((r) => r.json()).then((d) => {
      setPolishList(d.templates ?? []);
      if (d.default) setPolishDefault(d.default);
    }).catch(() => { /* ignore */ });
    fetch("/api/deai-templates").then((r) => r.json()).then((d) => {
      setDeaiList(d.templates ?? []);
      if (d.default) setDeaiDefault(d.default);
    }).catch(() => { /* ignore */ });
  }, []);

  // ===== 写作方法库 =====
  const openSkill = async (info: SkillInfo) => {
    setEditSkill(info);
    setSkillMsg("");
    try {
      const r = await fetch(`/api/skills/${info.name}`);
      const d = await r.json();
      if (!r.ok) throw new Error(d.error ?? "读取失败");
      setSkillContent(d.content ?? "");
    } catch (e) {
      setSkillMsg((e as Error).message);
    }
  };

  const saveSkill = async () => {
    if (!editSkill) return;
    setSkillBusy(true);
    setSkillMsg("");
    try {
      const r = await fetch(`/api/skills/${editSkill.name}`, {
        method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ content: skillContent })
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error ?? "保存失败");
      setSkillMsg("已保存，即时生效。");
      await refreshSkills();
    } catch (e) {
      setSkillMsg((e as Error).message);
    } finally {
      setSkillBusy(false);
    }
  };

  const resetSkill = async () => {
    if (!editSkill) return;
    if (!window.confirm(`恢复「${editSkill.label}」到内置默认？当前自定义内容会被覆盖。`)) return;
    setSkillBusy(true);
    setSkillMsg("");
    try {
      const r = await fetch(`/api/skills/${editSkill.name}/reset`, { method: "POST" });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error ?? "恢复失败");
      setSkillContent(d.content ?? "");
      setSkillMsg("已恢复默认。");
      await refreshSkills();
    } catch (e) {
      setSkillMsg((e as Error).message);
    } finally {
      setSkillBusy(false);
    }
  };

  // ===== 故事模板库 =====
  const refreshGenres = async () => {
    try { const r = await fetch("/api/genres"); const d = await r.json(); setGList(d.genres ?? []); } catch { /* ignore */ }
  };
  const createGenreT = async () => {
    const name = gNewName.trim(); if (!name) return;
    setGBusy(true); setGMsg("");
    try {
      const res = await fetch("/api/genres", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name, base: gNewBase || undefined }) });
      const d = await res.json(); if (!res.ok) throw new Error(d.error ?? "创建失败");
      setGNewName(""); setGNewBase(""); setGMsg("已创建，点「✏️ 编辑」填写内容。"); await refreshGenres();
    } catch (e) { setGMsg((e as Error).message); } finally { setGBusy(false); }
  };
  const openG = async (name: string) => {
    setGModal(name); setGMsg("");
    try { const r = await fetch(`/api/genres/${encodeURIComponent(name)}`); const d = await r.json(); setGContent(d.content ?? ""); } catch (e) { setGMsg((e as Error).message); }
  };
  const saveG = async () => {
    if (!gModal) return;
    setGBusy(true); setGMsg("");
    try {
      const res = await fetch(`/api/genres/${encodeURIComponent(gModal)}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ content: gContent }) });
      const d = await res.json(); if (!res.ok) throw new Error(d.error ?? "保存失败");
      setGModal(null);
    } catch (e) { setGMsg((e as Error).message); } finally { setGBusy(false); }
  };
  const delG = async (name: string) => {
    if (!window.confirm(`删除故事模板「${name}」？`)) return;
    setGBusy(true); setGMsg("");
    try {
      const res = await fetch(`/api/genres/${encodeURIComponent(name)}`, { method: "DELETE" });
      const d = await res.json(); if (!res.ok) throw new Error(d.error ?? "删除失败");
      await refreshGenres();
    } catch (e) { setGMsg((e as Error).message); } finally { setGBusy(false); }
  };

  // ===== 细纲方法论库 =====
  const refreshMethods = async () => {
    try { const r = await fetch("/api/detail-methods"); const d = await r.json(); setMList(d.methods ?? []); } catch { /* ignore */ }
  };
  const createMethodT = async () => {
    const name = mNewName.trim(); if (!name) return;
    setMBusy(true); setMMsg("");
    try {
      const res = await fetch("/api/detail-methods", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name, base: mNewBase || undefined }) });
      const d = await res.json(); if (!res.ok) throw new Error(d.error ?? "创建失败");
      setMNewName(""); setMNewBase(""); setMMsg("已创建，点「✏️ 编辑」写方法论。"); await refreshMethods();
    } catch (e) { setMMsg((e as Error).message); } finally { setMBusy(false); }
  };
  const openM = async (name: string) => {
    setMModal(name); setMMsg("");
    try { const r = await fetch(`/api/detail-methods/${encodeURIComponent(name)}`); const d = await r.json(); setMContent(d.content ?? ""); } catch (e) { setMMsg((e as Error).message); }
  };
  const saveM = async () => {
    if (!mModal) return;
    setMBusy(true); setMMsg("");
    try {
      const res = await fetch(`/api/detail-methods/${encodeURIComponent(mModal)}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ content: mContent }) });
      const d = await res.json(); if (!res.ok) throw new Error(d.error ?? "保存失败");
      setMModal(null);
    } catch (e) { setMMsg((e as Error).message); } finally { setMBusy(false); }
  };
  const delM = async (name: string) => {
    if (!window.confirm(`删除细纲方法论「${name}」？已引用它的故事将回落默认。`)) return;
    setMBusy(true); setMMsg("");
    try {
      const res = await fetch(`/api/detail-methods/${encodeURIComponent(name)}`, { method: "DELETE" });
      const d = await res.json(); if (!res.ok) throw new Error(d.error ?? "删除失败");
      await refreshMethods();
    } catch (e) { setMMsg((e as Error).message); } finally { setMBusy(false); }
  };

  // ===== 写作要求 =====
  const refreshStyles = async () => {
    try {
      const [a, b] = await Promise.all([
        fetch("/api/styles/templates").then((r) => r.json()),
        fetch("/api/styles/polish-templates").then((r) => r.json())
      ]);
      setStyleList(a.templates ?? []);
      if (a.default) setStyleDefault(a.default);
      setPolishList(b.templates ?? []);
      if (b.default) setPolishDefault(b.default);
    } catch { /* ignore */ }
  };
  const createStyle = async () => {
    const name = styleNewName.trim(); if (!name) return;
    setStyleBusy(true); setStyleMsg("");
    try {
      const res = await fetch("/api/styles/templates", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name, base: styleNewBase || undefined }) });
      const d = await res.json(); if (!res.ok) throw new Error(d.error ?? "创建失败");
      setStyleNewName(""); setStyleNewBase(""); setStyleMsg("已创建写作要求。"); await refreshStyles();
    } catch (e) { setStyleMsg((e as Error).message); } finally { setStyleBusy(false); }
  };
  const openStyle = async (name: string) => {
    setStyleModal(name); setStyleMsg("");
    try { const r = await fetch(`/api/styles/templates/${encodeURIComponent(name)}`); const d = await r.json(); setStyleContent(d.content ?? ""); } catch (e) { setStyleMsg((e as Error).message); }
  };
  const saveStyle = async () => {
    if (!styleModal) return;
    setStyleBusy(true); setStyleMsg("");
    try {
      const res = await fetch(`/api/styles/templates/${encodeURIComponent(styleModal)}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ content: styleContent }) });
      const d = await res.json(); if (!res.ok) throw new Error(d.error ?? "保存失败");
      setStyleModal(null);
    } catch (e) { setStyleMsg((e as Error).message); } finally { setStyleBusy(false); }
  };
  const delStyle = async (name: string) => {
    if (!window.confirm(`删除写作要求「${name}」？`)) return;
    setStyleBusy(true); setStyleMsg("");
    try {
      const res = await fetch(`/api/styles/templates/${encodeURIComponent(name)}`, { method: "DELETE" });
      const d = await res.json(); if (!res.ok) throw new Error(d.error ?? "删除失败");
      await refreshStyles();
    } catch (e) { setStyleMsg((e as Error).message); } finally { setStyleBusy(false); }
  };

  // ===== 文风润色要求 =====
  const createPolish = async () => {
    const name = polishNewName.trim(); if (!name) return;
    setPolishBusy(true); setPolishMsg("");
    try {
      const res = await fetch("/api/styles/polish-templates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, base: polishNewBase || undefined })
      });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error ?? "创建失败");
      setPolishNewName(""); setPolishNewBase("");
      setPolishMsg("已新建润色模板，点铅笔图标即可编辑。");
      await refreshStyles();
    } catch (e) { setPolishMsg((e as Error).message); } finally { setPolishBusy(false); }
  };
  const openPolish = async (name: string) => {
    setPolishModal(name); setPolishMsg("");
    try { const r = await fetch(`/api/styles/polish-templates/${encodeURIComponent(name)}`); const d = await r.json(); setPolishContent(d.content ?? ""); } catch (e) { setPolishMsg((e as Error).message); }
  };
  const savePolish = async () => {
    if (!polishModal) return;
    setPolishBusy(true); setPolishMsg("");
    try {
      const res = await fetch(`/api/styles/polish-templates/${encodeURIComponent(polishModal)}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ content: polishContent }) });
      const d = await res.json(); if (!res.ok) throw new Error(d.error ?? "保存失败");
      setPolishModal(null);
    } catch (e) { setPolishMsg((e as Error).message); } finally { setPolishBusy(false); }
  };
  const delPolish = async (name: string) => {
    if (name === polishDefault) return;
    if (!window.confirm(`删除润色要求「${name}」？\n\n对应写作要求会保留；润色时若找不到配对润色要求，会回落默认润色要求。`)) return;
    setPolishDelBusy(name); setPolishMsg("");
    try {
      const res = await fetch(`/api/styles/polish-templates/${encodeURIComponent(name)}`, { method: "DELETE" });
      const d = await res.json(); if (!res.ok) throw new Error(d.error ?? "删除失败");
      await refreshStyles();
    } catch (e) { setPolishMsg((e as Error).message); } finally { setPolishDelBusy(""); }
  };

  // ===== 去AI味提示词 =====
  const refreshDeai = async () => {
    try {
      const r = await fetch("/api/deai-templates");
      const d = await r.json();
      setDeaiList(d.templates ?? []);
      if (d.default) setDeaiDefault(d.default);
    } catch { /* ignore */ }
  };
  const createDeai = async () => {
    const name = deaiNewName.trim(); if (!name) return;
    setDeaiBusy(true); setDeaiMsg("");
    try {
      const res = await fetch("/api/deai-templates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, base: deaiNewBase || undefined })
      });
      const d = await res.json(); if (!res.ok) throw new Error(d.error ?? "创建失败");
      setDeaiNewName(""); setDeaiNewBase("");
      setDeaiMsg("已创建，点「✏️ 编辑」查看或修改。");
      await refreshDeai();
    } catch (e) { setDeaiMsg((e as Error).message); } finally { setDeaiBusy(false); }
  };
  const openDeai = async (name: string) => {
    setDeaiModal(name); setDeaiMsg("");
    try {
      const r = await fetch(`/api/deai-templates/${encodeURIComponent(name)}`);
      const d = await r.json();
      if (!r.ok) throw new Error(d.error ?? "读取失败");
      setDeaiContent(d.content ?? "");
    } catch (e) { setDeaiMsg((e as Error).message); }
  };
  const saveDeai = async () => {
    if (!deaiModal) return;
    setDeaiBusy(true); setDeaiMsg("");
    try {
      const res = await fetch(`/api/deai-templates/${encodeURIComponent(deaiModal)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: deaiContent })
      });
      const d = await res.json(); if (!res.ok) throw new Error(d.error ?? "保存失败");
      setDeaiModal(null);
    } catch (e) { setDeaiMsg((e as Error).message); } finally { setDeaiBusy(false); }
  };
  const delDeai = async (name: string) => {
    if (name === deaiDefault) return;
    if (!window.confirm(`删除去AI味提示词「${name}」？`)) return;
    setDeaiDelBusy(name); setDeaiMsg("");
    try {
      const res = await fetch(`/api/deai-templates/${encodeURIComponent(name)}`, { method: "DELETE" });
      const d = await res.json(); if (!res.ok) throw new Error(d.error ?? "删除失败");
      await refreshDeai();
    } catch (e) { setDeaiMsg((e as Error).message); } finally { setDeaiDelBusy(""); }
  };

  const mainSkills = MAIN_ORDER.map((n) => skills.find((s) => s.name === n)).filter(Boolean) as SkillInfo[];

  return (
    <div className="content">
      <h2 style={{ fontSize: 18, marginBottom: 4 }}>写作设置</h2>
      <div className="card-sub" style={{ marginBottom: 12, fontSize: 12 }}>
        这里放与“怎么写/怎么复核”有关的规则：写作方法（含文字与剧情复核）、写作要求、文风润色要求、故事模板、分镜细纲方法论、去AI味提示词。模型、温度、输出上限等仍在 <a href="#/settings">AI 设置</a>。
      </div>

      <section className="set-col" style={{ marginTop: 0 }}>
        <div className="set-col-head"><span>✍️ 写作方法库</span></div>
        <div className="card-sub" style={{ marginBottom: 8, fontSize: 12 }}>
          这些是规划、成章、润色、文字与剧情复核的主规则。落笔纪律、硬规则等正文可直接改。带 <code>{`{{占位符}}`}</code> 的注入点和 <code>## 模式：…</code> 标题是工作流接口，保存时会校验必须保留，否则该段动态数据无法注入。「文字与剧情复核」里的「## 检测标准」控制评分权重与扫描词表。
        </div>
        {skillsMsg && <div className="notice error" style={{ marginBottom: 8 }}>{skillsMsg}</div>}
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {mainSkills.map((s) => (
            <button key={s.name} className="btn sm" onClick={() => void openSkill(s)} title={MAIN_HINT[s.name]}>
              ✏️ {s.label}
            </button>
          ))}
        </div>
      </section>

      <section className="set-col" style={{ marginTop: 14 }}>
        <div className="set-col-head"><span>🗂️ 故事模板库</span></div>
        {gMsg && <div className="notice" style={{ marginBottom: 8, fontSize: 12 }}>{gMsg}</div>}
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center", marginBottom: 8 }}>
          {gList.map((n) => (
            <span key={n} className="tpl-chip">
              🗂️ {n}
              {n === "默认" && <span className="ed-stat">基础</span>}
              <button className="chip-act" title="编辑" onClick={() => void openG(n)}>✏️</button>
              {n !== "默认" && <button className="chip-act danger" title="删除" onClick={() => void delG(n)}>🗑</button>}
            </span>
          ))}
        </div>
        <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
          <input className="ed-input" style={{ width: 150 }} placeholder="模板名" value={gNewName} onChange={(e) => setGNewName(e.target.value)} />
          <select className="ed-input" style={{ width: 150 }} value={gNewBase} onChange={(e) => setGNewBase(e.target.value)}>
            <option value="">以「默认」为底</option>
            {gList.map((n) => <option key={n} value={n}>以「{n}」为底</option>)}
          </select>
          <button className="btn sm primary" disabled={gBusy} onClick={() => void createGenreT()}>新建模板</button>
          <span className="ed-stat">题材文字包含模板名即自动命中；无命中用「默认」。</span>
        </div>
      </section>

      <section className="set-col" style={{ marginTop: 14 }}>
        <div className="set-col-head"><span>📋 分镜细纲方法论库</span></div>
        <div className="card-sub" style={{ marginBottom: 8, fontSize: 12 }}>
          只服务镜头感分镜细纲。文件顶部 <code>---</code> 里配置镜头数/标签/强标签/预算容差，正文写方法论；不同题材可各建一套。旧剧情点细纲方法论已归档。
        </div>
        {mMsg && <div className="notice" style={{ marginBottom: 8, fontSize: 12 }}>{mMsg}</div>}
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center", marginBottom: 8 }}>
          {mList.map((n) => (
            <span key={n} className="tpl-chip">
              📋 {n}
              {n === "默认细纲模版" && <span className="ed-stat">内置默认</span>}
              <button className="chip-act" title="编辑" onClick={() => void openM(n)}>✏️</button>
              {n !== "默认细纲模版" && <button className="chip-act danger" title="删除" onClick={() => void delM(n)}>🗑</button>}
            </span>
          ))}
        </div>
        <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
          <input className="ed-input" style={{ width: 150 }} placeholder="套名" value={mNewName} onChange={(e) => setMNewName(e.target.value)} />
          <select className="ed-input" style={{ width: 150 }} value={mNewBase} onChange={(e) => setMNewBase(e.target.value)}>
            <option value="">以「默认细纲模版」为底</option>
            {mList.map((n) => <option key={n} value={n}>以「{n}」为底</option>)}
          </select>
          <button className="btn sm primary" disabled={mBusy} onClick={() => void createMethodT()}>新建一套</button>
        </div>
      </section>

      <section className="set-col" style={{ marginTop: 14 }}>
        <div className="set-col-head">
          <span>📝 写作要求</span>
        </div>
        <div className="card-sub" style={{ marginBottom: 8, fontSize: 12 }}>
          所有故事统一读取这里维护的总库；故事相关的要求留在本库，句法、段落、标点等文字质量要求在配对的「文风润色要求」里。
        </div>
        {styleMsg && <div className="notice" style={{ marginBottom: 8, fontSize: 12 }}>{styleMsg}</div>}
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center", marginBottom: 8 }}>
          {styleList.map((n) => (
            <span key={n} className="tpl-chip">
              📄 {n}
              {n === styleDefault && <span className="ed-stat">默认</span>}
              <button className="chip-act" title="编辑" onClick={() => void openStyle(n)}>✏️</button>
              {n !== styleDefault && <button className="chip-act danger" title="删除" onClick={() => void delStyle(n)}>🗑</button>}
            </span>
          ))}
        </div>
        <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
          <input className="ed-input" style={{ width: 150 }} placeholder="新名称" value={styleNewName} onChange={(e) => setStyleNewName(e.target.value)} />
          <select className="ed-input" style={{ width: 150 }} value={styleNewBase} onChange={(e) => setStyleNewBase(e.target.value)}>
            <option value="">以「{styleDefault}」为底</option>
            {styleList.map((n) => <option key={n} value={n}>以「{n}」为底</option>)}
          </select>
          <button className="btn sm primary" disabled={styleBusy} onClick={() => void createStyle()}>新建写作要求</button>
          <span className="ed-stat">与「文风润色要求」独立管理，不再自动连带增删。</span>
        </div>
      </section>

      <section className="set-col" style={{ marginTop: 14 }}>
        <div className="set-col-head">
          <span>🎨 文风润色要求</span>
        </div>
        <div className="card-sub" style={{ marginBottom: 8, fontSize: 12 }}>
          独立润色模板库：保留「默认润色要求」作为通用母版，可按需派生权谋、情感、喜剧、武侠、玄幻等题材润色模板。润色时只处理文字质量，不改变剧情事实、人物视角和章末落点。
        </div>
        {polishMsg && <div className="notice" style={{ marginBottom: 8, fontSize: 12 }}>{polishMsg}</div>}
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center", marginBottom: 8 }}>
          {polishList.map((n) => (
            <span key={n} className="tpl-chip">
              🎨 {n}
              {n === polishDefault && <span className="ed-stat">默认</span>}
              <button className="chip-act" title="编辑" onClick={() => void openPolish(n)}>✏️</button>
              {n !== polishDefault && (
                <button className="chip-act danger" title="删除" disabled={polishDelBusy === n} onClick={() => void delPolish(n)}>
                  🗑
                </button>
              )}
            </span>
          ))}
        </div>
        <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
          <input className="ed-input" style={{ width: 170 }} placeholder="新模板名（如：喜剧润色要求）" value={polishNewName} onChange={(e) => setPolishNewName(e.target.value)} />
          <select className="ed-input" style={{ width: 190 }} value={polishNewBase} onChange={(e) => setPolishNewBase(e.target.value)}>
            <option value="">以「{polishDefault}」为底</option>
            {polishList.map((n) => <option key={n} value={n}>以「{n}」为底</option>)}
          </select>
          <button className="btn sm primary" disabled={polishBusy} onClick={() => void createPolish()}>新建模板</button>
          <span className="ed-stat">默认润色要求不可删除；其余模板可独立新建、编辑、删除。</span>
        </div>
      </section>

      <section className="set-col" style={{ marginTop: 14 }}>
        <div className="set-col-head">
          <span>🧹 去AI味提示词</span>
        </div>
        <div className="card-sub" style={{ marginBottom: 8, fontSize: 12 }}>
          独立于润色与文字复核，只服务「去AI味」工作流：检测与按建议改写都会读取这里选中的模板。
          默认模板来自 humanizer-zh 的 31 条检查点（MIT），并补充了小说语境下的保留边界。可在章节编辑器的「去AI味」卡片里选择模板；新建时可以以任一已有模板为底。
        </div>
        {deaiMsg && <div className="notice" style={{ marginBottom: 8, fontSize: 12 }}>{deaiMsg}</div>}
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center", marginBottom: 8 }}>
          {deaiList.map((n) => (
            <span key={n} className="tpl-chip">
              🧹 {n}
              {n === deaiDefault && <span className="ed-stat">默认</span>}
              <button className="chip-act" title="编辑" onClick={() => void openDeai(n)}>✏️</button>
              {n !== deaiDefault && (
                <button className="chip-act danger" title="删除" disabled={deaiDelBusy === n} onClick={() => void delDeai(n)}>
                  🗑
                </button>
              )}
            </span>
          ))}
        </div>
        <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
          <input className="ed-input" style={{ width: 170 }} placeholder="新模板名" value={deaiNewName} onChange={(e) => setDeaiNewName(e.target.value)} />
          <select className="ed-input" style={{ width: 190 }} value={deaiNewBase} onChange={(e) => setDeaiNewBase(e.target.value)}>
            <option value="">以「{deaiDefault}」为底</option>
            {deaiList.map((n) => <option key={n} value={n}>以「{n}」为底</option>)}
          </select>
          <button className="btn sm primary" disabled={deaiBusy} onClick={() => void createDeai()}>新建模板</button>
          <span className="ed-stat">默认模板不可删除；其余模板可编辑、删除。</span>
        </div>
      </section>





      {editSkill && (
        <div className="modal-mask">
          <div className="sticker-modal skill-modal" onClick={(e) => e.stopPropagation()}>
            <div className="sticker-modal-head">
              ✍️ 编辑写作方法 · {editSkill.label}
            </div>
            <div className="ed-stat" style={{ marginBottom: 6 }}>
              {MAIN_HINT[editSkill.name] ?? "写作方法主文件。"}
            </div>
            {(editSkill.requiredTokens.length > 0 || editSkill.requiredModes.length > 0) && (
              <div className="notice" style={{ marginBottom: 6, fontSize: 12 }}>
                必须保留的工作流接口：
                {editSkill.requiredTokens.map((t) => <code key={t} style={{ marginRight: 6 }}>{`{{${t}}}`}</code>)}
                {editSkill.requiredModes.map((m) => <code key={m} style={{ marginRight: 6 }}>{`## 模式：${m}`}</code>)}
                <div style={{ marginTop: 3 }}>落笔纪律/硬规则等正文规则可以改；删掉上述接口将无法保存。</div>
              </div>
            )}
            {skillMsg && <div className="notice error" style={{ marginBottom: 6, fontSize: 12 }}>{skillMsg}</div>}
            <textarea className="ed-input" rows={18} value={skillContent} onChange={(e) => setSkillContent(e.target.value)}
              style={{ width: "100%", boxSizing: "border-box", resize: "vertical", fontFamily: "var(--mono)", fontSize: 12, lineHeight: 1.6 }} />
            <div style={{ display: "flex", gap: 8, marginTop: 10, alignItems: "center" }}>
              <button className="btn sm primary" disabled={skillBusy} onClick={() => void saveSkill()}>{skillBusy ? "保存中…" : "保存"}</button>
              <button className="btn sm" disabled={skillBusy} onClick={() => void resetSkill()}>恢复默认</button>
              <div style={{ flex: 1 }} />
              <button className="btn sm" onClick={() => setEditSkill(null)}>关闭</button>
            </div>
          </div>
        </div>
      )}

      {styleModal && (
        <div className="modal-mask">
          <div className="sticker-modal skill-modal" onClick={(e) => e.stopPropagation()}>
            <div className="sticker-modal-head">📝 编辑写作要求 · {styleModal}</div>
            <div className="ed-stat" style={{ marginBottom: 6 }}>
              这里只放与故事有关的要求：题材调性、叙事视角、人物与对话、章型与场景目标等。句法、段落、标点、用词、字数感等写进配对的「文风润色要求」。
            </div>
            {styleMsg && <div className="notice error" style={{ marginBottom: 6, fontSize: 12 }}>{styleMsg}</div>}
            <textarea className="ed-input" rows={16} value={styleContent} onChange={(e) => setStyleContent(e.target.value)}
              style={{ width: "100%", boxSizing: "border-box", resize: "vertical", fontFamily: "var(--mono)", fontSize: 12, lineHeight: 1.6 }} />
            <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
              <button className="btn sm primary" disabled={styleBusy} onClick={() => void saveStyle()}>{styleBusy ? "保存中…" : "保存"}</button>
              <button className="btn sm" onClick={() => setStyleModal(null)}>关闭</button>
            </div>
          </div>
        </div>
      )}

      {polishModal && (
        <div className="modal-mask">
          <div className="sticker-modal skill-modal" onClick={(e) => e.stopPropagation()}>
            <div className="sticker-modal-head">🎨 编辑文风润色要求 · {polishModal}</div>
            <div className="ed-stat" style={{ marginBottom: 6 }}>
              只负责文字质量；必须保留剧情事实、人物关系、视角、时间线与章末落点。润色时与对应写作要求一起注入。
            </div>
            {polishMsg && <div className="notice error" style={{ marginBottom: 6, fontSize: 12 }}>{polishMsg}</div>}
            <textarea className="ed-input" rows={16} value={polishContent} onChange={(e) => setPolishContent(e.target.value)}
              style={{ width: "100%", boxSizing: "border-box", resize: "vertical", fontFamily: "var(--mono)", fontSize: 12, lineHeight: 1.6 }} />
            <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
              <button className="btn sm primary" disabled={polishBusy} onClick={() => void savePolish()}>{polishBusy ? "保存中…" : "保存"}</button>
              <button className="btn sm" onClick={() => setPolishModal(null)}>关闭</button>
            </div>
          </div>
        </div>
      )}

      {gModal && (
        <div className="modal-mask">
          <div className="sticker-modal skill-modal" onClick={(e) => e.stopPropagation()}>
            <div className="sticker-modal-head">🗂️ 编辑故事模板 · {gModal}</div>
            {gMsg && <div className="notice" style={{ marginBottom: 6, fontSize: 12 }}>{gMsg}</div>}
            <textarea className="ed-input" rows={16} value={gContent} onChange={(e) => setGContent(e.target.value)}
              style={{ width: "100%", boxSizing: "border-box", resize: "vertical", fontFamily: "var(--mono)", fontSize: 12, lineHeight: 1.6 }} />
            <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
              <button className="btn sm primary" disabled={gBusy} onClick={() => void saveG()}>{gBusy ? "保存中…" : "保存"}</button>
              <button className="btn sm" onClick={() => setGModal(null)}>关闭</button>
            </div>
          </div>
        </div>
      )}

      {mModal && (
        <div className="modal-mask">
          <div className="sticker-modal skill-modal" onClick={(e) => e.stopPropagation()}>
            <div className="sticker-modal-head">📋 编辑分镜细纲方法论 · {mModal}</div>
            <div className="card-sub" style={{ marginBottom: 6, fontSize: 12 }}>
              方法头配置：shots_min / shots_max / tags / strong_tags / budget_tolerance；正文写分镜要求。保存后按文件名作为方法名。
            </div>
            {mMsg && <div className="notice" style={{ marginBottom: 6, fontSize: 12 }}>{mMsg}</div>}
            <textarea className="ed-input" rows={16} value={mContent} onChange={(e) => setMContent(e.target.value)}
              style={{ width: "100%", boxSizing: "border-box", resize: "vertical", fontFamily: "var(--mono)", fontSize: 12, lineHeight: 1.6 }} />
            <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
              <button className="btn sm primary" disabled={mBusy} onClick={() => void saveM()}>{mBusy ? "保存中…" : "保存"}</button>
              <button className="btn sm" onClick={() => setMModal(null)}>关闭</button>
            </div>
          </div>
        </div>
      )}

      {deaiModal && (
        <div className="modal-mask">
          <div className="sticker-modal skill-modal" onClick={(e) => e.stopPropagation()}>
            <div className="sticker-modal-head">🧹 编辑去AI味提示词 · {deaiModal}</div>
            <div className="ed-stat" style={{ marginBottom: 6 }}>
              这里是「去AI味」工作流使用的规则正文。保存后即时生效；已经生成的检测报告会因模板变化而失效，需要重新检测。
            </div>
            {deaiMsg && <div className="notice error" style={{ marginBottom: 6, fontSize: 12 }}>{deaiMsg}</div>}
            <textarea className="ed-input" rows={22} value={deaiContent} onChange={(e) => setDeaiContent(e.target.value)}
              style={{ width: "100%", boxSizing: "border-box", resize: "vertical", fontFamily: "var(--mono)", fontSize: 12, lineHeight: 1.6 }} />
            <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
              <button className="btn sm primary" disabled={deaiBusy} onClick={() => void saveDeai()}>{deaiBusy ? "保存中…" : "保存"}</button>
              <button className="btn sm" onClick={() => setDeaiModal(null)}>关闭</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
