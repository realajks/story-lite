import { useCallback, useEffect, useState } from "react";
import { storyApi, exportImportApi } from "../api/client";
import type { Story } from "../types";
import ImportDialog from "../components/ImportDialog";

const STATUS_LABEL: Record<string, string> = {
  collecting: "采集中",
  ready: "可生成大纲",
  outlining: "大纲生成中",
  outline_draft: "大纲草稿",
  outline_confirmed: "大纲已确认",
  detailing: "细纲生成中",
  done: "已完成"
};

/** 列表结构文案（字数不在故事层设定，只标结构架构） */
function sizeLabel(s: Story): string {
  if (s.architecture === "flow") return "整篇（不分章）";
  if (s.architecture === "chapters") return "单一章节";
  return "卷/章";
}

export default function StoryListPage() {
  const [stories, setStories] = useState<Story[]>([]);
  const [loading, setLoading] = useState(true);
  const [showNew, setShowNew] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newGenre, setNewGenre] = useState("");
  const [newCoreIdea, setNewCoreIdea] = useState("");
  const [simpleMode, setSimpleMode] = useState(true); // 默认简易模式
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [showImport, setShowImport] = useState(false);
  const [exporting, setExporting] = useState(false);

  const load = useCallback(async () => {
    try {
      const { stories } = await storyApi.list();
      setStories(stories);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const create = async () => {
    if (!newTitle.trim()) { setError("请填故事暂定名"); return; }
    setBusy(true);
    setError("");
    try {
      const { story } = await storyApi.create({
        title: newTitle.trim(),
        genre: newGenre.trim(),
        core_idea: newCoreIdea.trim(),
        mode: simpleMode ? "simple" : "full"
      });
      window.location.hash = `#/story/${story.id}`;
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  const remove = async (id: string) => {
    if (!window.confirm("确定删除这个故事？卷/章/剧情点会一并删除，不可恢复。")) return;
    try {
      await storyApi.remove(id);
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const exportAll = async () => {
    setExporting(true);
    setError("");
    try {
      await exportImportApi.exportAll();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setExporting(false);
    }
  };

  const exportOne = async (id: string) => {
    setError("");
    try {
      await exportImportApi.exportStory(id);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <div className="content">
      <div style={{ display: "flex", alignItems: "center", marginBottom: 16, gap: 8, flexWrap: "wrap" }}>
        <h2 style={{ fontSize: 18 }}>我的故事</h2>
        <div style={{ flex: 1 }} />
        <button className="btn" onClick={exportAll} disabled={exporting}>
          {exporting ? "打包中…" : "📦 导出全部"}
        </button>
        <button className="btn" onClick={() => { setShowImport(true); setError(""); }}>
          📥 导入
        </button>
        <button className="btn primary" onClick={() => setShowNew(!showNew)}>
          {showNew ? "收起" : "＋ 新建故事"}
        </button>
      </div>

      {error && <div className="notice error">{error}</div>}

      {showImport && (
        <ImportDialog
          onDone={(msg) => {
            setShowImport(false);
            if (msg) window.alert(msg);
            void load();
          }}
          onClose={() => setShowImport(false)}
        />
      )}

      {showNew && (
        <div className="card">
          <div className="card-title">新建故事</div>
          <label className="field">
            <span className="label">故事暂定名 *</span>
            <input type="text" value={newTitle} onChange={(e) => setNewTitle(e.target.value)} placeholder="例如：星际邮差" />
          </label>
          <div className="row">
            <label className="field">
              <span className="label">题材 / 类型</span>
              <input type="text" value={newGenre} onChange={(e) => setNewGenre(e.target.value)} placeholder="例如：科幻 / 都市 / 玄幻…" />
            </label>
          </div>
          <label className="field">
            <span className="label">核心创意（一句话）</span>
            <textarea value={newCoreIdea} onChange={(e) => setNewCoreIdea(e.target.value)} placeholder="例如：一名普通快递员意外觉醒时间回溯能力" />
          </label>
          <label className="field" style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <input type="checkbox" style={{ width: "auto" }} checked={simpleMode} onChange={(e) => setSimpleMode(e.target.checked)} />
            <span className="label" style={{ margin: 0 }}>
              ✨ 简易模式（默认，推荐）
              <span style={{ fontWeight: 400, color: "var(--text-dim)" }}>——界面简洁，只走"大纲 → 章纲 → 细纲 → 成章"主流程；角色/文风/资料保留，故事线/伏笔收进「高级」。</span>
            </span>
          </label>
          {!simpleMode && (
            <div className="card-sub" style={{ marginBottom: 6 }}>
              📋 完整模式 = 现在的工作台全部能力（故事管理/伏笔管理等面板直接展示）。
            </div>
          )}
          <div style={{ display: "flex", gap: 10 }}>
            <button className="btn primary" onClick={create} disabled={busy}>
              {busy ? "创建中…" : "创建并进入工作台"}
            </button>
            <button className="btn" onClick={() => setShowNew(false)}>取消</button>
          </div>
          <div className="card-sub" style={{ marginTop: 10 }}>
            更详细的信息（人物、结局、剧情走向等）可以创建后在故事工作台里补；先填"暂定名 + 题材 + 核心创意"即可开始，其余 AI 会先替你补并在草稿里标注。
          </div>
        </div>
      )}

      {loading ? (
        <div className="empty"><span className="spinner" />加载中…</div>
      ) : stories.length === 0 ? (
        <div className="empty">
          <p>还没有故事。</p>
          <p style={{ marginTop: 8 }}>点右上角「新建故事」，或先到「AI 设置」配置 DeepSeek / Gemini 等 API Key。</p>
        </div>
      ) : (
        stories.map((s) => (
          <div key={s.id} className="story-list-item" onClick={() => { window.location.hash = `#/story/${s.id}`; }}>
            <div style={{ flex: 1 }}>
              <div className="title">{s.title || "（未命名故事）"}</div>
              <div className="meta">
                {s.genre || "未填题材"} · {sizeLabel(s)}
                {s.core_idea ? ` · ${s.core_idea.slice(0, 40)}${s.core_idea.length > 40 ? "…" : ""}` : ""}
              </div>
            </div>
            <span className={`badge ${s.status}`}>{STATUS_LABEL[s.status] ?? s.status}</span>
            <button
              className="btn sm"
              title="导出此项目为 zip"
              onClick={(e) => { e.stopPropagation(); void exportOne(s.id); }}
            >导出</button>
            <button
              className="btn danger sm"
              onClick={(e) => { e.stopPropagation(); void remove(s.id); }}
            >删除</button>
          </div>
        ))
      )}
    </div>
  );
}
