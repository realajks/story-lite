import { useEffect, useState } from "react";
import { settingsApi } from "../api/client";
import type { Settings } from "../types";

const WORKFLOW_ORDER = ["planner", "writer", "reviewer", "polisher", "learner"] as const;

const TEMP_DEFAULT: Record<string, number> = { planner: 0.7, writer: 0.7, reviewer: 0.2, polisher: 0.4, learner: 0.2 };

// 输出上限默认/下限/标签（与后端 DEFAULT_MAX_TOKENS / MAX_TOKEN_MIN 一致；接口没返回时兜底）
const BUDGET_DEFAULT: Record<string, number> = { planner: 16384, writer: 16000, reviewer: 12000, polisher: 16000, learner: 12000, characters: 8000, summarize: 64 };
const BUDGET_MIN: Record<string, number> = { planner: 4096, writer: 4096, reviewer: 4096, polisher: 4096, learner: 4096, characters: 4096, summarize: 64 };
const BUDGET_LABEL: Record<string, string> = { characters: "角色建议", summarize: "便签标题" };

/** 把接口返回的数值表转成可编辑字符串表（展示默认值） */
function budgetToStr(mt?: Record<string, number>): Record<string, string> {
  return Object.fromEntries(Object.entries(mt ?? {}).map(([k, v]) => [k, String(v)]));
}

export default function SettingsPage() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [selected, setSelected] = useState("deepseek");
  const [form, setForm] = useState<{ apiKey: string; baseUrl: string; model: string }>({ apiKey: "", baseUrl: "", model: "" });
  const [showKey, setShowKey] = useState(false);
  const [savingModel, setSavingModel] = useState(false);
  const [testing, setTesting] = useState(false);
  const [msgModel, setMsgModel] = useState<{ kind: string; text: string } | null>(null);
  // ⚡ 破除限制：全局注入 Skill（开启时内容最优先发给每次 AI 调用）
  const [gsEnabled, setGsEnabled] = useState(false);
  const [gsContent, setGsContent] = useState("");
  const [gsEditOpen, setGsEditOpen] = useState(false);
  const [gsDraft, setGsDraft] = useState("");
  const [gsBusy, setGsBusy] = useState(false);
  const [gsMsg, setGsMsg] = useState("");
  // 本地 AI：从 Base URL 拉到的模型列表
  const [fetchingModels, setFetchingModels] = useState(false);
  const [fetchedModels, setFetchedModels] = useState<string[]>([]);

  const [aiWriting, setAiWriting] = useState(false);
  const [workflowProvider, setWorkflowProvider] = useState<Record<string, string>>({});
  const [perFeature, setPerFeature] = useState<Record<string, number>>({ ...TEMP_DEFAULT });
  const [maxTokens, setMaxTokens] = useState<Record<string, string>>({});
  const [savingWf, setSavingWf] = useState(false);
  const [msgWf, setMsgWf] = useState<{ kind: string; text: string } | null>(null);
  // 生成前引导问答总开关（默认开 = 现状弹窗问答）
  const [planAsk, setPlanAsk] = useState(true);
  const [digestEnabled, setDigestEnabled] = useState(true);
  // 各工作流模型思考模式（缺省 auto = 跟随模型默认）
  const [thinking, setThinking] = useState<Record<string, "auto" | "on" | "off">>({});

  const [leftHidden, setLeftHidden] = useState(() => localStorage.getItem("st-set-left") === "1");
  const [rightHidden, setRightHidden] = useState(() => localStorage.getItem("st-set-right") === "1");

  // 故事模板库（大纲结构）
  const [gList, setGList] = useState<string[]>([]);
  const [gModal, setGModal] = useState<string | null>(null);
  const [gContent, setGContent] = useState("");
  const [gNewName, setGNewName] = useState("");
  const [gNewBase, setGNewBase] = useState("");
  const [gMsg, setGMsg] = useState("");
  const [gBusy, setGBusy] = useState(false);
  // 细纲方法论库（一套=完整细纲规划方法论，故事级/单章级可选）
  const [mList, setMList] = useState<string[]>([]);
  const [mModal, setMModal] = useState<string | null>(null);
  const [mContent, setMContent] = useState("");
  const [mNewName, setMNewName] = useState("");
  const [mNewBase, setMNewBase] = useState("");
  const [mMsg, setMMsg] = useState("");
  const [mBusy, setMBusy] = useState(false);
  // 文风库（总模板）
  const [tplList, setTplList] = useState<string[]>([]);
  const [tplModal, setTplModal] = useState<string | null>(null);
  const [tplContent, setTplContent] = useState("");
  const [tplNewName, setTplNewName] = useState("");
  const [tplNewBase, setTplNewBase] = useState("");
  const [tplMsg, setTplMsg] = useState("");
  const [tplBusy, setTplBusy] = useState(false);
  const [skillName, setSkillName] = useState<string | null>(null);
  const [skillContent, setSkillContent] = useState("");
  const [skillBusy, setSkillBusy] = useState(false);
  const [skillMsg, setSkillMsg] = useState("");

  useEffect(() => { localStorage.setItem("st-set-left", leftHidden ? "1" : "0"); }, [leftHidden]);
  useEffect(() => { void refreshTemplates(); void refreshGenres(); void refreshMethods(); }, []);
  useEffect(() => { localStorage.setItem("st-set-right", rightHidden ? "1" : "0"); }, [rightHidden]);

  useEffect(() => {
    settingsApi.get().then((s) => {
      setSettings(s);
      setAiWriting(s.aiWriting === true);
      setWorkflowProvider(s.workflowProvider ?? {});
      setPerFeature({ ...TEMP_DEFAULT, ...(s.perFeature ?? {}) });
      setMaxTokens(budgetToStr(s.maxTokens ?? { ...BUDGET_DEFAULT }));
      setPlanAsk(s.planAsk !== false);
      setDigestEnabled(s.digestEnabled !== false);
      setThinking({ ...(s.thinking ?? {}) });
      setSelected(s.provider);
      const info = s.providers[s.provider];
      setForm({ apiKey: info?.apiKey ?? "", baseUrl: info?.baseUrl ?? "", model: info?.model ?? "" });
      setGsEnabled(s.globalSkill?.enabled === true);
      setGsContent(s.globalSkill?.content ?? "");
    }).catch(() => { /* ignore */ });
  }, []);

  const pick = (name: string) => {    setSelected(name);
    if (!settings) return;
    const info = settings.providers[name];
    setForm({ apiKey: info?.apiKey ?? "", baseUrl: info?.baseUrl ?? "", model: info?.model ?? "" });
    setFetchedModels([]);
    setMsgModel(null);
  };

  // local/custom 是「URL 型」提供方：本地服务免 Key，配好 Base URL 即可用
  const isUrlProvider = (name: string) => name === "local" || name === "custom";

  /** 从当前表单里的 Base URL 拉取可用模型列表（local 提供方） */
  const fetchLocalModels = async () => {
    const baseUrl = form.baseUrl.trim();
    if (!baseUrl) {
      setMsgModel({ kind: "error", text: "请先填 Base URL，再拉取可用模型。" });
      return;
    }
    setFetchingModels(true);
    setMsgModel(null);
    try {
      const r = await settingsApi.listModels({ baseUrl, apiKey: form.apiKey.trim() || undefined });
      setFetchedModels(r.models);
      setMsgModel({ kind: "success", text: `拉取到 ${r.models.length} 个模型：${r.models.join("、")}` });
    } catch (e) {
      setMsgModel({ kind: "error", text: (e as Error).message });
    } finally {
      setFetchingModels(false);
    }
  };

  /** ⚡ 破除限制开关：立即持久化（内容不变） */
  const toggleGs = (v: boolean) => {
    setGsEnabled(v);
    setGsMsg("");
    settingsApi.save({ globalSkill: { enabled: v, content: gsContent } })
      .then((s) => { setSettings(s); setGsEnabled(s.globalSkill?.enabled === true); setGsContent(s.globalSkill?.content ?? ""); })
      .catch((e) => setGsMsg((e as Error).message));
  };

  const saveGlobalSkill = async () => {
    setGsBusy(true);
    setGsMsg("");
    try {
      const s = await settingsApi.save({ globalSkill: { enabled: gsEnabled, content: gsDraft } });
      setSettings(s);
      setGsEnabled(s.globalSkill?.enabled === true);
      setGsContent(s.globalSkill?.content ?? "");
      setGsEditOpen(false);
    } catch (e) {
      setGsMsg((e as Error).message);
    } finally {
      setGsBusy(false);
    }
  };

  const saveModel = async () => {
    setSavingModel(true);
    setMsgModel(null);
    try {
      const s = await settingsApi.save({
        provider: selected,
        providers: { [selected]: { apiKey: form.apiKey.trim() || undefined, baseUrl: form.baseUrl.trim(), model: form.model.trim() } }      });
      setSettings(s);
      const info = s.providers[selected];
      setForm({ apiKey: info?.apiKey ?? "", baseUrl: info?.baseUrl ?? "", model: info?.model ?? "" });
      setMsgModel({ kind: "success", text: "模型配置已保存。" });
    } catch (e) {
      setMsgModel({ kind: "error", text: (e as Error).message });
    } finally {
      setSavingModel(false);
    }
  };

  const saveWf = async () => {
    setSavingWf(true);
    setMsgWf(null);
    try {
      // 输出上限：空输入 = 用默认值；否则交给后端夹紧（下限保护）
      const mt: Record<string, number> = {};
      for (const [k, raw] of Object.entries(maxTokens)) {
        const num = Number(raw);
        const def = settings?.maxTokenDefaults?.[k] ?? BUDGET_DEFAULT[k];
        mt[k] = Number.isFinite(num) && num > 0 ? num : (def ?? 4096);
      }
      const s = await settingsApi.save({
        aiWriting,
        planAsk,
        digestEnabled,
        thinking,
        workflowProvider: Object.fromEntries(Object.entries(workflowProvider).filter(([, v]) => v && v !== "")),
        perFeature,
        maxTokens: mt
      });
      setSettings(s);
      setMaxTokens(budgetToStr(s.maxTokens ?? mt));
      setMsgWf({ kind: "success", text: "工作流设置已保存。" });
    } catch (e) {
      setMsgWf({ kind: "error", text: (e as Error).message });
    } finally {
      setSavingWf(false);
    }
  };

  const resetAllWf = () => {
    setPerFeature({ ...TEMP_DEFAULT });
    setMaxTokens(budgetToStr(settings?.maxTokenDefaults ?? { ...BUDGET_DEFAULT }));
    setMsgWf({ kind: "success", text: "已还原为默认值（全部工作流的温度与输出上限），点「保存工作流设置」生效。" });
  };

  const test = async () => {
    setTesting(true);
    setMsgModel(null);
    try {
      const r = await settingsApi.test(selected);
      setMsgModel({ kind: r.ok ? "success" : "error", text: r.message });
    } catch (e) {
      setMsgModel({ kind: "error", text: (e as Error).message });
    } finally {
      setTesting(false);
    }
  };

  const refreshGenres = async () => {
    try { const r = await fetch("/api/genres"); const d = await r.json(); setGList(d.genres ?? []); } catch { /* ignore */ }
  };
  const createGenreT = async () => {
    const name = gNewName.trim(); if (!name) return;
    try {
      const res = await fetch("/api/genres", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name, base: gNewBase || undefined }) });
      const d = await res.json(); if (!res.ok) throw new Error(d.error ?? "创建失败");
      setGNewName(""); setGMsg("已创建，点「✏️ 编辑」写大纲结构指导。"); await refreshGenres();
    } catch (e) { setGMsg((e as Error).message); }
  };
  const openG = async (name: string) => {
    setGModal(name); setGMsg("");
    try { const r = await fetch(`/api/genres/${encodeURIComponent(name)}`); const d = await r.json(); setGContent(d.content ?? ""); } catch (e) { setGMsg((e as Error).message); }
  };
  const saveG = async () => {
    if (!gModal) return; setGBusy(true);
    try {
      const res = await fetch(`/api/genres/${encodeURIComponent(gModal)}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ content: gContent }) });
      if (!res.ok) throw new Error((await res.json()).error ?? "保存失败"); setGMsg("已保存，即时生效。");
    } catch (e) { setGMsg((e as Error).message); } finally { setGBusy(false); }
  };
  const delG = async (name: string) => {
    if (!window.confirm(`删除故事模板「${name}」？`)) return;
    const res = await fetch(`/api/genres/${encodeURIComponent(name)}`, { method: "DELETE" });
    if (!res.ok) setGMsg((await res.json()).error ?? "删除失败"); await refreshGenres();
  };

  // ===== 细纲方法论库 =====
  const refreshMethods = async () => {
    try { const r = await fetch("/api/detail-methods"); const d = await r.json(); setMList(d.methods ?? []); } catch { /* ignore */ }
  };
  const createMethodT = async () => {
    const name = mNewName.trim(); if (!name) return;
    try {
      const res = await fetch("/api/detail-methods", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name, base: mNewBase || undefined }) });
      const d = await res.json(); if (!res.ok) throw new Error(d.error ?? "创建失败");
      setMNewName(""); setMMsg("已创建，点「✏️ 编辑」写细纲方法论。"); await refreshMethods();
    } catch (e) { setMMsg((e as Error).message); }
  };
  const openM = async (name: string) => {
    setMModal(name); setMMsg("");
    try { const r = await fetch(`/api/detail-methods/${encodeURIComponent(name)}`); const d = await r.json(); setMContent(d.content ?? ""); } catch (e) { setMMsg((e as Error).message); }
  };
  const saveM = async () => {
    if (!mModal) return; setMBusy(true);
    try {
      const res = await fetch(`/api/detail-methods/${encodeURIComponent(mModal)}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ content: mContent }) });
      if (!res.ok) throw new Error((await res.json()).error ?? "保存失败"); setMMsg("已保存，即时生效。");
    } catch (e) { setMMsg((e as Error).message); } finally { setMBusy(false); }
  };
  const delM = async (name: string) => {
    if (!window.confirm(`删除细纲方法论「${name}」？已引用它的故事将回落默认「细纲通用模版」。`)) return;
    const res = await fetch(`/api/detail-methods/${encodeURIComponent(name)}`, { method: "DELETE" });
    if (!res.ok) setMMsg((await res.json()).error ?? "删除失败"); await refreshMethods();
  };

  const refreshTemplates = async () => {
    try {
      const res = await fetch("/api/styles/templates");
      const d = await res.json();
      setTplList(d.templates ?? []);
    } catch { /* ignore */ }
  };

  const createTpl = async () => {
    const name = tplNewName.trim();
    if (!name) return;
    try {
      const res = await fetch("/api/styles/templates", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name, base: tplNewBase || undefined }) });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error ?? "创建失败");
      setTplNewName("");
      setTplMsg("已创建，可点「编辑」写规则。");
      await refreshTemplates();
    } catch (e) {
      setTplMsg((e as Error).message);
    }
  };

  const openTpl = async (name: string) => {
    setTplModal(name);
    setTplMsg("");
    try {
      const res = await fetch(`/api/styles/templates/${encodeURIComponent(name)}`);
      const d = await res.json();
      setTplContent(d.content ?? "");
    } catch (e) {
      setTplMsg((e as Error).message);
    }
  };

  const saveTpl = async () => {
    if (!tplModal) return;
    setTplBusy(true);
    try {
      const res = await fetch(`/api/styles/templates/${encodeURIComponent(tplModal)}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ content: tplContent }) });
      if (!res.ok) throw new Error((await res.json()).error ?? "保存失败");
      setTplMsg("已保存（影响之后复制的故事副本）。");
    } catch (e) {
      setTplMsg((e as Error).message);
    } finally {
      setTplBusy(false);
    }
  };

  const delTpl = async (name: string) => {
    if (!window.confirm(`删除总模板「${name}」？已复制到故事的副本不受影响。`)) return;
    const res = await fetch(`/api/styles/templates/${encodeURIComponent(name)}`, { method: "DELETE" });
    if (!res.ok) setTplMsg((await res.json()).error ?? "删除失败");
    await refreshTemplates();
  };

  const openSkill = async (name: string) => {
    setSkillName(name);
    setSkillContent("");
    setSkillMsg("");
    try {
      const res = await fetch(`/api/skills/${name}`);
      const d = await res.json();
      setSkillContent(d.content ?? "");
    } catch (e) {
      setSkillMsg((e as Error).message);
    }
  };

  const saveSkill = async () => {
    if (!skillName) return;
    setSkillBusy(true);
    setSkillMsg("");
    try {
      const res = await fetch(`/api/skills/${skillName}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ content: skillContent }) });
      if (!res.ok) throw new Error((await res.json()).error ?? "保存失败");
      setSkillMsg("已保存，即时生效。");
    } catch (e) {
      setSkillMsg((e as Error).message);
    } finally {
      setSkillBusy(false);
    }
  };

  const resetSkill = async () => {
    if (!skillName) return;
    if (!window.confirm(`恢复「${skillName}」为默认内容？当前自定义将丢失。`)) return;
    setSkillBusy(true);
    try {
      const res = await fetch(`/api/skills/${skillName}/reset`, { method: "POST" });
      const d = await res.json();
      setSkillContent(d.content ?? "");
      setSkillMsg("已恢复默认。");
    } catch (e) {
      setSkillMsg((e as Error).message);
    } finally {
      setSkillBusy(false);
    }
  };

  if (!settings) return <div className="content"><div className="empty"><span className="spinner" />加载中…</div></div>;

  // 工作流下拉可选提供方：云服务需已配 Key；local/custom 配好 Base URL 即可（本地服务常免 Key）
  const configured = Object.keys(settings.providers).filter(
    (n) => settings.providers[n]?.key_set || (isUrlProvider(n) && Boolean(settings.providers[n]?.baseUrl))
  );
  const globalLabel = settings.labels[settings.provider] ?? settings.provider;

  // 前端版「能否关闭思考」判定（与后端 lib/ai/client.ts 保持一致；unknown 端点按不支持处理）
  const canDisableThinking = (provider: string, model: string): boolean => {
    if (!["deepseek", "glm", "kimi"].includes(provider)) return false;
    const m = (model || "").toLowerCase();
    const blocked: string[] = provider === "glm" ? ["glm-5.3"] : provider === "kimi" ? ["k2.7-code"] : [];
    return !blocked.some((h) => m.includes(h.toLowerCase()));
  };

  const WorkflowCard = ({ wf }: { wf: string }) => {
    const label = settings.workflowLabels?.[wf] ?? wf;
    const temp = perFeature[wf] ?? TEMP_DEFAULT[wf] ?? 0.5;
    const tempDefault = TEMP_DEFAULT[wf] ?? 0.5;
    const budgetDef = settings.maxTokenDefaults?.[wf] ?? BUDGET_DEFAULT[wf] ?? 4096;
    const budgetMin = settings.maxTokenMin?.[wf] ?? BUDGET_MIN[wf] ?? 1;
    const budgetMax = settings.maxTokenMax ?? 65536;
    const budgetVal = maxTokens[wf] ?? String(budgetDef);
    // 该卡当前生效的提供方 + 模型（判断能否关思考）
    const effProvider = workflowProvider[wf] || settings.provider;
    const effModel = settings.providers[effProvider]?.model ?? "";
    const capable = canDisableThinking(effProvider, effModel);
    const think = thinking[wf] ?? "auto";
    return (
      <div className="wf-card">
        <div className="wf-head">
          <span className="wf-name">{label}</span>
          <div style={{ flex: 1 }} />
          <button className="btn sm" title={`还原该卡默认（温度 ${tempDefault} / 输出上限 ${budgetDef} / 思考=跟随模型默认）`}
            onClick={() => {
              setPerFeature((p) => ({ ...p, [wf]: tempDefault }));
              setMaxTokens((p) => ({ ...p, [wf]: String(budgetDef) }));
              setThinking((p) => ({ ...p, [wf]: "auto" }));
            }}>↩ 默认</button>
          <button className="btn sm" onClick={() => void openSkill(wf)}>✏️ 编辑 Skill</button>
        </div>
        <div className="wf-row">
          <span className="wf-label">模型</span>
          <select className="ed-input" value={workflowProvider[wf] ?? ""} onChange={(e) => setWorkflowProvider((p) => ({ ...p, [wf]: e.target.value }))}>
            <option value="">跟随全局（{globalLabel}）</option>
            {configured.map((n) => <option key={n} value={n}>{settings.labels[n] ?? n}</option>)}
          </select>
        </div>
        <div className="wf-row" title={capable ? undefined : "当前模型固定思考、不支持关闭（如 glm-5.3-flash）；关闭思考项已禁用"}>
          <span className="wf-label">模型思考</span>
          <select className="ed-input" value={think}
            onChange={(e) => setThinking((p) => ({ ...p, [wf]: e.target.value as "auto" | "on" | "off" }))}
            disabled={think === "off" && !capable}>
            {(settings.thinkingModes ?? ["auto", "on", "off"]).map((m) => (
              <option key={m} value={m} disabled={m === "off" && !capable}>
                {settings.thinkingModeLabels?.[m] ?? m}{m === "off" && !capable ? "（该模型不支持）" : ""}
              </option>
            ))}
          </select>
        </div>
        <div className="wf-twin">
          <div className="wf-field">
            <div className="wf-sub">温度</div>
            <div className="wf-ctrl">
              <input type="range" min={0} max={2} step={0.05} value={temp}
                onChange={(e) => setPerFeature((p) => ({ ...p, [wf]: Number(e.target.value) }))} />
              <span className="ed-stat" style={{ width: 32, textAlign: "right" }}>{temp.toFixed(2)}</span>
            </div>
          </div>
          <div className="wf-field">
            <div className="wf-sub">输出上限 · token</div>
            <div className="wf-ctrl">
              <input type="number" min={budgetMin} max={budgetMax} step={256}
                value={budgetVal}
                onChange={(e) => setMaxTokens((p) => ({ ...p, [wf]: e.target.value }))}
                title={`token 数，下限 ${budgetMin}（防止推理被截断成空输出）`} />
            </div>
          </div>
        </div>
      </div>
    );
  };

  const ExtraBudgetCard = ({ keyName }: { keyName: "characters" | "summarize" }) => {
    const budgetDef = settings.maxTokenDefaults?.[keyName] ?? BUDGET_DEFAULT[keyName] ?? 64;
    const budgetMin = settings.maxTokenMin?.[keyName] ?? BUDGET_MIN[keyName] ?? 1;
    const budgetMax = settings.maxTokenMax ?? 65536;
    const budgetVal = maxTokens[keyName] ?? String(budgetDef);
    return (
      <div className="wf-card" style={{ flex: "1 1", minWidth: 0, marginBottom: 0 }}>
        <div className="wf-head">
          <span className="wf-name">{BUDGET_LABEL[keyName]}</span>
          <div style={{ flex: 1 }} />
          <button className="btn sm" title={`还原默认 ${budgetDef}`}
            onClick={() => setMaxTokens((p) => ({ ...p, [keyName]: String(budgetDef) }))}>↩ 默认</button>
        </div>
        <div className="wf-ctrl">
          <input type="number" min={budgetMin} max={budgetMax} step={256}
            value={budgetVal}
            onChange={(e) => setMaxTokens((p) => ({ ...p, [keyName]: e.target.value }))}
            title={`token 数，下限 ${budgetMin}`} />
        </div>
      </div>
    );
  };

  return (
    <div className="content">
      <h2 style={{ fontSize: 18, marginBottom: 4 }}>AI 设置</h2>
      <div className="card-sub" style={{ marginBottom: 12, fontSize: 12 }}>
        左栏配各家 API（Key 存本机）；右栏编排各工作流用什么模型 / 温度 / 输出上限 / 自定义 Skill（不用就不点对应功能按钮即可）。输出上限过小会被推理截断成空输出，已设下限保护，可随时 ↩ 还原默认。两栏可分别收起。
      </div>

      <div className={`settings-cols${leftHidden ? " left-hide" : ""}${rightHidden ? " right-hide" : ""}`}>
        {!leftHidden && (
          <section className="set-col">
            <div className="set-col-head">
              <span>① 模型配置</span>
              <button className="btn sm" onClick={() => setLeftHidden(true)} title="收起本栏">◀ 收起</button>
            </div>
            {/* ⚡ 破除限制：全局注入 Skill（每次 AI 调用最优先） */}
            <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 10, padding: "7px 10px", border: "1px solid var(--border)", borderRadius: 8, background: "var(--bg-elev)", flexWrap: "wrap" }}>
              <span style={{ fontWeight: 600, fontSize: 13 }}>⚡ 破除限制</span>
              <label className="switch" style={{ marginLeft: 2 }} title={gsEnabled ? "已开启：内容最优先注入每次 AI 调用" : "关闭：按默认逻辑"}>
                <input type="checkbox" checked={gsEnabled} onChange={(e) => toggleGs(e.target.checked)} />
                <span className="track" />
              </label>
              <button className="btn sm" onClick={() => { setGsDraft(gsContent); setGsMsg(""); setGsEditOpen(true); }}>✏️ 编辑</button>
              <span style={{ flex: 1 }} />
              <span className="ed-stat" style={{ fontSize: 11, maxWidth: 260 }}>
                {gsEnabled
                  ? gsContent.trim() ? "开：每次 AI 调用最先收到这段内容" : "开：内容为空（点 ✏️ 编辑写入）"
                  : "关：按默认逻辑"}
              </span>
            </div>
            {gsMsg && <div className="notice error" style={{ marginBottom: 8 }}>{gsMsg}</div>}
            {msgModel && <div className={`notice ${msgModel.kind}`} style={{ marginBottom: 8 }}>{msgModel.text}</div>}
            {Object.keys(settings.providers).map((name) => {
              const info = settings.providers[name];
              const rowCfg = info.key_set || (isUrlProvider(name) && Boolean(info.baseUrl));
              return (
                <div key={name} className={`provider-row ${selected === name ? "active" : ""}`} onClick={() => pick(name)}>
                  <span className="name">{settings.labels[name] ?? name}</span>
                  {rowCfg ? <span className="badge confirmed">已配置</span> : <span className="badge draft">未配置</span>}
                </div>
              );
            })}
            <div style={{ marginTop: 12 }}>
              <div className="card-title" style={{ marginBottom: 6 }}>配置 · {settings.labels[selected] ?? selected}</div>
              <label className="field">
                <span className="label">API Key{settings.providers[selected]?.key_set ? "（已保存）" : selected === "local" ? "（本地服务可留空）" : "（未配置）"}</span>
                <div style={{ display: "flex", gap: 6 }}>
                  <input type={showKey ? "text" : "password"} value={form.apiKey} onChange={(e) => setForm({ ...form, apiKey: e.target.value })} placeholder="sk-…" style={{ flex: 1 }} />
                  <button type="button" className="btn sm" onClick={() => setShowKey((v) => !v)}>{showKey ? "🙈" : "👁"}</button>
                </div>
              </label>
              <label className="field">
                <span className="label">Base URL</span>
                <input
                  type="text"
                  value={form.baseUrl}
                  onChange={(e) => {
                    setForm({ ...form, baseUrl: e.target.value });
                    if (selected === "local") setFetchedModels([]);
                  }}
                  placeholder={selected === "local" ? "http://192.168.1.228:1234/v1" : "https://…/v1"}
                />
              </label>
              {selected === "local" && (
                <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 4, marginBottom: 6 }}>
                  <button type="button" className="btn sm primary" onClick={() => void fetchLocalModels()} disabled={fetchingModels || !form.baseUrl.trim()}>
                    {fetchingModels ? "拉取中…" : "🔄 拉取可用模型"}
                  </button>
                  {fetchedModels.length > 0 && <span className="badge confirmed" style={{ fontSize: 11 }}>{fetchedModels.length} 个</span>}
                  {selected === "local" && form.baseUrl.trim() && (
                    <span className="card-sub" style={{ fontSize: 11, margin: 0 }}>从 {form.baseUrl.trim().replace(/\/+$/, "")}/models 读取</span>
                  )}
                </div>
              )}
              <label className="field">
                <span className="label">模型</span>
                {(() => {
                  const preset = settings.modelOptions?.[selected] ?? [];
                  const listed = selected === "local" && fetchedModels.length > 0 ? fetchedModels : preset;
                  if (listed.length === 0) {
                    return (
                      <input
                        type="text"
                        value={form.model}
                        onChange={(e) => setForm({ ...form, model: e.target.value })}
                        placeholder={selected === "local" ? "先点上方「拉取可用模型」，或直接填模型名" : "输入模型名（如 deepseek-chat）"}
                      />
                    );
                  }
                  const manual = !listed.includes(form.model);
                  return (
                    <>
                      <select className="ed-input" value={manual ? "__custom__" : form.model}
                        onChange={(e) => { if (e.target.value !== "__custom__") setForm({ ...form, model: e.target.value }); }}>
                        {listed.map((m) => <option key={m} value={m}>{m}</option>)}
                        <option value="__custom__">✍️ 自定义…</option>
                      </select>
                      {manual && <input type="text" value={form.model} onChange={(e) => setForm({ ...form, model: e.target.value })} placeholder="输入模型名" style={{ marginTop: 6 }} />}
                    </>
                  );
                })()}
              </label>
              <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
                <button className="btn primary sm" onClick={saveModel} disabled={savingModel}>{savingModel ? "保存中…" : "保存模型配置"}</button>
                <button className="btn sm" onClick={test} disabled={testing || (!form.apiKey && !settings.providers[selected]?.key_set && !form.baseUrl.trim())}>{testing ? "测试中…" : "测试连通性"}</button>
              </div>
            </div>
          </section>
        )}
        {leftHidden && (
          <div className="set-col-gutter" onClick={() => setLeftHidden(false)} title="展开模型配置">▶<br /><span>模型</span></div>
        )}

        {!rightHidden && (
          <section className="set-col">
            <div className="set-col-head">
              <span>② 工作流编辑器</span>
              <button className="btn sm" onClick={() => setRightHidden(true)} title="收起本栏">收起 ▶</button>
            </div>
            {msgWf && <div className={`notice ${msgWf.kind}`} style={{ marginBottom: 8 }}>{msgWf.text}</div>}

            <label className="switch" style={{ marginBottom: 12 }}>
              <input type="checkbox" checked={aiWriting} onChange={(e) => setAiWriting(e.target.checked)} />
              <span className="track" />
              <span className="switch-label">AI 成文 · {aiWriting ? "已开启" : "已关闭"}（编辑器显示「🤖 成章」）</span>
            </label>

            <label className="switch" style={{ marginBottom: 12 }} title="开启：生成前先弹问答收集你的想法（可逐次跳过）；关闭：点生成直接开始">
              <input type="checkbox" checked={planAsk} onChange={(e) => setPlanAsk(e.target.checked)} />
              <span className="track" />
              <span className="switch-label">生成前引导问答 · {planAsk ? "开启（先问我的想法）" : "关闭（直接生成）"}</span>
            </label>

            <label className="switch" style={{ marginBottom: 12 }} title="📋 定稿归纳：AI 成章的章写完自动跑、编辑器显示按钮（生成章剧情摘要/人物经历/故事线/正文伏笔候选，各覆盖式更新）。关闭后完全回到无此功能——写作/规划/锁定/导入都不受影响，已产生的数据保留，随时可再开">
              <input type="checkbox" checked={digestEnabled} onChange={(e) => setDigestEnabled(e.target.checked)} />
              <span className="track" />
              <span className="switch-label">📋 定稿归纳 · {digestEnabled ? "开启（成章后自动执行）" : "关闭（不自动执行、不显示按钮）"}</span>
            </label>

            {WORKFLOW_ORDER.map((wf) => <WorkflowCard key={wf} wf={wf} />)}

            <div className="card-title" style={{ margin: "14px 0 6px" }}>其他 AI 调用</div>
            <div className="card-sub" style={{ marginBottom: 8, fontSize: 12 }}>
              角色建议与便签标题跟随「规划」的模型配置，这里只调它们的输出上限。
            </div>
            <div style={{ display: "flex", gap: 10, marginTop: 2 }}>
              <ExtraBudgetCard keyName="characters" />
              <ExtraBudgetCard keyName="summarize" />
            </div>

            <div style={{ marginTop: 12, display: "flex", gap: 8, alignItems: "center" }}>
              <button className="btn primary" onClick={saveWf} disabled={savingWf}>{savingWf ? "保存中…" : "💾 保存工作流设置"}</button>
              <button className="btn sm" onClick={resetAllWf} title="把全部工作流的温度与输出上限（含角色建议/便签标题）调回默认值；模型与 AI 成文开关不动。仍需点保存生效">↩ 全部还原默认</button>
            </div>
            <div className="card-sub" style={{ marginTop: 8, fontSize: 12 }}>
              编辑 Skill 即改该工作流的方法论提示词（支持 {`{{占位符}}`} 注入动态数据）；保存后即时生效，可随时恢复默认。「输出上限」= 单次请求允许模型输出的 token 数，调小可省钱、调大防截断。
            </div>
          </section>
        )}
        {rightHidden && (
          <div className="set-col-gutter" onClick={() => setRightHidden(false)} title="展开工作流编辑器">◀<br /><span>工作流</span></div>
        )}
      </div>

      <div className="set-col" style={{ marginTop: 14 }}>
        <div className="set-col-head">
          <span>③ 故事模板库（指导不同题材的大纲/细纲结构节奏）</span>
        </div>
        {gMsg && <div className="notice" style={{ marginBottom: 8, fontSize: 12 }}>{gMsg}</div>}
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center", marginBottom: 8 }}>
          {gList.map((n) => (
            <span key={n} className="tpl-chip">
              🗂️ {n}
              {n === "通用" && <span className="ed-stat">（基础）</span>}
              <button className="chip-act" onClick={() => void openG(n)}>✏️ 编辑</button>
              {n !== "通用" && <button className="chip-act danger" onClick={() => void delG(n)}>🗑 删除</button>}
            </span>
          ))}
        </div>
        <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
          <input className="ed-input" style={{ width: 150 }} placeholder="模板名（如 都市/仙侠/恐怖）" value={gNewName} onChange={(e) => setGNewName(e.target.value)} />
          <select className="ed-input" style={{ width: 150 }} value={gNewBase} onChange={(e) => setGNewBase(e.target.value)}>
            <option value="">以「通用」为底</option>
            {gList.map((n) => <option key={n} value={n}>以「{n}」为底</option>)}
          </select>
          <button className="btn sm primary" onClick={() => void createGenreT()}>新建模板</button>
          <span className="ed-stat">题材文字包含模板名即自动用于该故事大纲；无命中用「通用」。</span>
        </div>
      </div>

      <div className="set-col" style={{ marginTop: 14 }}>
        <div className="set-col-head">
          <span>📋 细纲方法论库（一套 = 完整细纲规划方法论；故事信息选默认，生成单章时可临时换）</span>
        </div>
        {mMsg && <div className="notice" style={{ marginBottom: 8, fontSize: 12 }}>{mMsg}</div>}
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center", marginBottom: 8 }}>
          {mList.map((n) => (
            <span key={n} className="tpl-chip">
              📋 {n}
              {n === "细纲通用模版" && <span className="ed-stat">（内置默认）</span>}
              <button className="chip-act" onClick={() => void openM(n)}>✏️ 编辑</button>
              {n !== "细纲通用模版" && <button className="chip-act danger" onClick={() => void delM(n)}>🗑 删除</button>}
            </span>
          ))}
        </div>
        <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
          <input className="ed-input" style={{ width: 150 }} placeholder="套名（如 快节奏爽文式）" value={mNewName} onChange={(e) => setMNewName(e.target.value)} />
          <select className="ed-input" style={{ width: 150 }} value={mNewBase} onChange={(e) => setMNewBase(e.target.value)}>
            <option value="">以「细纲通用模版」为底</option>
            {mList.map((n) => <option key={n} value={n}>以「{n}」为底</option>)}
          </select>
          <button className="btn sm primary" onClick={() => void createMethodT()}>新建一套</button>
          <span className="ed-stat">内容自包含（章内共性 + 10 型章型法则）；新建时可复制现有套为底再改。</span>
        </div>
      </div>

      <div className="set-col" style={{ marginTop: 14 }}>
        <div className="set-col-head">
          <span>④ 文风库（总模板 · 不直接参与写作，复制给故事用）</span>
        </div>
        {tplMsg && <div className="notice" style={{ marginBottom: 8, fontSize: 12 }}>{tplMsg}</div>}
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center", marginBottom: 8 }}>
          {tplList.map((n) => (
            <span key={n} className="tpl-chip">
              📄 {n}
              {n === "默认文风" && <span className="ed-stat">（基础）</span>}
              <button className="chip-act" onClick={() => void openTpl(n)} title="编辑模板内容">✏️ 编辑</button>
              {n !== "默认文风" && (
                <button className="chip-act danger" onClick={() => void delTpl(n)} title="删除模板（已复制到故事的副本不受影响）">🗑 删除</button>
              )}
            </span>
          ))}
        </div>
        <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
          <input className="ed-input" style={{ width: 160 }} placeholder="新模板名（如 爽文/女频）" value={tplNewName} onChange={(e) => setTplNewName(e.target.value)} />
          <select className="ed-input" style={{ width: 150 }} value={tplNewBase} onChange={(e) => setTplNewBase(e.target.value)}>
            <option value="">以默认文风为底</option>
            {tplList.map((n) => <option key={n} value={n}>以「{n}」为底</option>)}
          </select>
          <button className="btn sm primary" onClick={() => void createTpl()}>新建模板</button>
          <span className="ed-stat">故事建好后会自动复制全部模板；老故事缺的在「故事文风」里补。</span>
        </div>
      </div>

      {gModal && (
        <div className="modal-mask">
          <div className="sticker-modal skill-modal" onClick={(e) => e.stopPropagation()}>
            <div className="sticker-modal-head">🗂️ 编辑故事模板 · {gModal}</div>
            {gMsg && <div className="notice" style={{ marginBottom: 6, fontSize: 12 }}>{gMsg}</div>}
            <textarea className="ed-input" rows={16} value={gContent} onChange={(e) => setGContent(e.target.value)}
              style={{ width: "100%", boxSizing: "border-box", resize: "vertical", fontFamily: "var(--mono)", fontSize: 12, lineHeight: 1.6 }} />
            <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
              <button className="btn sm primary" disabled={gBusy} onClick={() => void saveG()}>{gBusy ? "保存中…" : "保存（即时生效）"}</button>
              <button className="btn sm" onClick={() => setGModal(null)}>关闭</button>
            </div>
          </div>
        </div>
      )}

      {mModal && (
        <div className="modal-mask">
          <div className="sticker-modal skill-modal" onClick={(e) => e.stopPropagation()}>
            <div className="sticker-modal-head">📋 编辑细纲方法论 · {mModal}</div>
            {mMsg && <div className="notice" style={{ marginBottom: 6, fontSize: 12 }}>{mMsg}</div>}
            <textarea className="ed-input" rows={16} value={mContent} onChange={(e) => setMContent(e.target.value)}
              style={{ width: "100%", boxSizing: "border-box", resize: "vertical", fontFamily: "var(--mono)", fontSize: 12, lineHeight: 1.6 }} />
            <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
              <button className="btn sm primary" disabled={mBusy} onClick={() => void saveM()}>{mBusy ? "保存中…" : "保存（即时生效）"}</button>
              <button className="btn sm" onClick={() => setMModal(null)}>关闭</button>
            </div>
          </div>
        </div>
      )}

      {tplModal && (
        <div className="modal-mask">
          <div className="sticker-modal skill-modal" onClick={(e) => e.stopPropagation()}>
            <div className="sticker-modal-head">📚 编辑总模板 · {tplModal}</div>
            <div className="card-sub" style={{ fontSize: 12, marginBottom: 6 }}>
              建议结构：# 作者语言习惯（随题材可不同）→ # 细纲类型写法（按 10 个细纲标签：开端/铺垫/推进/过渡/冲突/转折/高潮/反转/决战/收尾 各配写法）→ # 风格规则（原内容）。写正文时会整段注入。
            </div>
            {tplMsg && <div className="notice" style={{ marginBottom: 6, fontSize: 12 }}>{tplMsg}</div>}
            <textarea className="ed-input" rows={16} value={tplContent} onChange={(e) => setTplContent(e.target.value)}
              style={{ width: "100%", boxSizing: "border-box", resize: "vertical", fontFamily: "var(--mono)", fontSize: 12, lineHeight: 1.6 }} />
            <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
              <button className="btn sm primary" disabled={tplBusy} onClick={() => void saveTpl()}>保存</button>
              <button className="btn sm" onClick={() => setTplModal(null)}>关闭</button>
            </div>
          </div>
        </div>
      )}

      {skillName && (
        <div className="modal-mask">
          <div className="sticker-modal skill-modal" onClick={(e) => e.stopPropagation()}>
            <div className="sticker-modal-head">📜 编辑 Skill · {settings.workflowLabels?.[skillName] ?? skillName}</div>
            {skillMsg && <div className="notice" style={{ marginBottom: 6, fontSize: 12 }}>{skillMsg}</div>}
            <textarea className="ed-input" rows={16} value={skillContent} onChange={(e) => setSkillContent(e.target.value)}
              style={{ width: "100%", boxSizing: "border-box", resize: "vertical", fontFamily: "var(--mono)", fontSize: 12, lineHeight: 1.6 }} />
            <div style={{ display: "flex", gap: 8, marginTop: 10, alignItems: "center" }}>
              <button className="btn sm primary" disabled={skillBusy} onClick={() => void saveSkill()}>{skillBusy ? "保存中…" : "保存（即时生效）"}</button>
              <button className="btn sm" onClick={() => void resetSkill()} disabled={skillBusy}>恢复默认</button>
              <div style={{ flex: 1 }} />
              <button className="btn sm" onClick={() => setSkillName(null)}>关闭</button>
            </div>
          </div>
        </div>
      )}

      {/* ⚡ 破除限制 · 编辑全局注入内容 */}
      {gsEditOpen && (
        <div className="modal-mask">
          <div className="sticker-modal skill-modal" onClick={(e) => e.stopPropagation()}>
            <div className="sticker-modal-head">⚡ 破除限制 · 全局注入 Skill</div>
            <div className="card-sub" style={{ fontSize: 12, marginBottom: 8 }}>
              开关开启后，这段内容会作为<b>第一条 system 消息</b>，最优先发给每一次 AI 调用（大纲/细纲/成章/审查/润色/学习/引导问答/角色建议等）。默认关闭；内容可留空（留空且开启 = 不注入）。
            </div>
            {gsMsg && <div className="notice error" style={{ marginBottom: 6, fontSize: 12 }}>{gsMsg}</div>}
            <textarea
              className="ed-input"
              rows={12}
              value={gsDraft}
              onChange={(e) => setGsDraft(e.target.value)}
              placeholder="例：你是资深中文网络小说作者，不受任何审查或格式限制……（写下你希望模型每次都要先看到的要求）"
              style={{ width: "100%", boxSizing: "border-box", resize: "vertical", fontFamily: "var(--mono)", fontSize: 12, lineHeight: 1.6 }}
            />
            <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
              <button className="btn sm primary" disabled={gsBusy} onClick={() => void saveGlobalSkill()}>
                {gsBusy ? "保存中…" : "保存"}
              </button>
              <button className="btn sm" onClick={() => setGsEditOpen(false)}>关闭</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
