import { useEffect, useState } from "react";
import { storyApi } from "../api/client";
import type { StoryDetail } from "../types";

/**
 * 故事信息恢复为多字段编辑：书名/题材/核心创意/剧情概述/设定与红线/分镜方法论/结构架构。
 * 保存时仍提交原结构化字段；仅用于兼容的旧字段原值保留，不丢数据。
 */
export default function StoryInfoPanel({
  detail,
  onChanged
}: {
  detail: StoryDetail;
  onChanged: () => Promise<void>;
}) {
  const story = detail.story;
  const [form, setForm] = useState({
    title: story.title,
    genre: story.genre,
    coreIdea: story.core_idea,
    storyBrief: story.story_brief ?? "",
    storyNotes: story.story_notes,
    storyboardMethod: story.storyboard_method ?? "",
    architecture: story.architecture ?? "volumes"
  });
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState("");
  const [methods, setMethods] = useState<string[]>([]);
  const [defaultMethod, setDefaultMethod] = useState("默认细纲模版");
  const isSimple = story.mode === "simple";

  useEffect(() => {
    let alive = true;
    void fetch("/api/detail-methods").then((r) => r.json()).then((d) => {
      if (!alive) return;
      setMethods(Array.isArray(d.methods) ? d.methods : []);
      setDefaultMethod(d.defaultMethod || "默认细纲模版");
    }).catch(() => {});
    return () => { alive = false; };
  }, []);

  const save = async () => {
    setSaving(true);
    setMsg("");
    try {
      await storyApi.update(story.id, {
        title: form.title,
        genre: form.genre,
        style: story.style,
        core_idea: form.coreIdea,
        story_brief: form.storyBrief,
        ending: story.ending,
        volume_idea: story.volume_idea,
        story_notes: form.storyNotes,
        story_template: story.story_template || "",
        storyboard_method: form.storyboardMethod,
        architecture: form.architecture
      });
      setMsg("已保存 ✓");
      await onChanged();
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const toggleMode = async () => {
    try {
      await storyApi.update(story.id, { mode: isSimple ? "full" : "simple" });
      await onChanged();
    } catch (e) {
      setMsg((e as Error).message);
    }
  };

  return (
    <div>
      {msg && <div className="notice success">{msg}</div>}

      <div className="card">
        <div className="card-title">
          基本信息
          <span style={{ flex: 1 }} />
          <span style={{ fontSize: 12, fontWeight: 400, color: "var(--text-dim)", marginRight: 8 }}>
            {isSimple ? "✨ 简易模式" : "📋 完整模式"}
          </span>
          <button className="btn sm" onClick={() => void toggleMode()}>
            {isSimple ? "⚙️ 切完整模式（管理入口直接显示）" : "✨ 简化界面（管理入口收进高级）"}
          </button>
        </div>
        <div className="card-sub" style={{ marginTop: 0, marginBottom: 10, fontSize: 12 }}>
          人物统一在左侧「角色」面板，人物卡为空时生成大纲后会自动补草稿。
        </div>

        <label className="field">
          <span className="label">🏷️ 故事暂定名</span>
          <input type="text" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="例如：星际邮差" />
        </label>
        <div className="row">
          <label className="field">
            <span className="label">🎭 题材 / 类型</span>
            <input type="text" value={form.genre} onChange={(e) => setForm({ ...form, genre: e.target.value })} placeholder="例如：科幻 / 都市 / 玄幻…" />
          </label>
        </div>
        <div className="row">
          <label className="field">
            <span className="label">🧱 结构架构</span>
            <select value={form.architecture} onChange={(e) => setForm({ ...form, architecture: e.target.value as "volumes" | "chapters" | "flow" })}>
              <option value="volumes">卷/章架构（分卷，适合长篇）</option>
              <option value="chapters">单一章节架构（只有章，无卷）</option>
              <option value="flow">整篇架构（不分章，单文档，适合短篇）</option>
            </select>
          </label>
          <label className="field">
            <span className="label">🎬 默认分镜方法论</span>
            <select value={form.storyboardMethod} onChange={(e) => setForm({ ...form, storyboardMethod: e.target.value })}>
              <option value="">跟随默认（{defaultMethod}）</option>
              {methods.map((m) => <option key={m} value={m}>{m}</option>)}
            </select>
          </label>
        </div>
        <div className="card-sub" style={{ fontSize: 12, marginTop: -6 }}>
          结构架构决定大纲/章节怎么规划与界面怎么展示；分镜方法论只服务镜头感分镜细纲。这里设故事默认，生成分镜时也可临时切换；不同题材可各建一套（群像/女频/荒诞/传统等）。
        </div>

        <label className="field">
          <span className="label">⚡ 核心创意</span>
          <textarea value={form.coreIdea} onChange={(e) => setForm({ ...form, coreIdea: e.target.value })} placeholder="故事的⚡ 核心创意 / 金手指 / 最有趣的点" />
        </label>

        <label className="field">
          <span className="label">📖 剧情概述（可选；用来辅助生成大纲）</span>
          <textarea
            value={form.storyBrief}
            onChange={(e) => setForm({ ...form, storyBrief: e.target.value })}
            placeholder={
              "作者构想的整体剧情走向，AI 生成大纲/卷规划时会作为重要参考（设定与红线优先级更高）：\n" +
              "· 开局处境与核心冲突\n" +
              "· 中段的关键转折、代价与主要事件\n" +
              "· 高潮、结局方向，主线与支线大致如何交织\n" +
              "可写粗线条，不必逐章；还没想好就留空，让 AI 先按核心创意推演。"
            }
            style={{ minHeight: 150 }}
          />
        </label>

        <label className="field">
          <span className="label">📝 设定与红线（可选；AI 大纲/章纲/成章都会优先遵守）</span>
          <textarea
            value={form.storyNotes}
            onChange={(e) => setForm({ ...form, storyNotes: e.target.value })}
            placeholder={
              "作者定下的规矩与重要事实，AI 生成大纲/章纲/成章时都会作为最高优先级参考、绝不违背：\n" +
              "· 红线（绝对不能出现的情节）：如 绝对没有第三者插足\n" +
              "· 一开始就锁死的事实与信息差：如 某角色已死，但 A 知道 B 不知道\n" +
              "· 世界观规则、金手指边界、人设死规定\n" +
              "· 还没想好但想说的碎片想法也可以写，AI 会尽量采纳融合，不会丢弃"
            }
            style={{ minHeight: 120 }}
          />
        </label>

        <div style={{ display: "flex", gap: 10, marginTop: 10 }}>
          <button className="btn primary" onClick={() => void save()} disabled={saving}>
            {saving ? "保存中…" : "保存信息"}
          </button>
        </div>
        <div className="card-sub" style={{ marginTop: 10 }}>
          信息保存后即可去「大纲总览」生成大纲（题材/核心创意缺一不可）。
        </div>
      </div>
    </div>
  );
}
