import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type MutableRefObject } from "react";
import { outlineApi, storyApi, exportImportApi } from "../api/client";
import type { StoryDetail, OutlineTree } from "../types";
import StoryInfoPanel from "../components/StoryInfoPanel";
import OverviewPanel from "../components/OverviewPanel";
import VolumePanel from "../components/VolumePanel";
import DetailPanel from "../components/DetailPanel";
import NotesPanel from "../components/NotesPanel";
import dynamic from "next/dynamic";
const ChapterEditor = dynamic(() => import("../components/ChapterEditor"), { ssr: false });
import CharactersPanel from "../components/CharactersPanel";
import ChapterNotes from "../components/ChapterNotes";
import VolumeNotes from "../components/VolumeNotes";
import StoryStylesPanel from "../components/StoryStylesPanel";
import ForeshadowPanel from "../components/ForeshadowPanel";
import MaterialsStudioPanel from "../components/MaterialsStudioPanel";
import StorylinesPanel from "../components/StorylinesPanel";
import ChapterPage from "../components/ChapterPage";

const STATUS_LABEL: Record<string, string> = {
  collecting: "采集中",
  ready: "可生成大纲",
  outlining: "大纲生成中",
  outline_draft: "大纲草稿（待确认）",
  outline_confirmed: "大纲已确认",
  detailing: "细纲生成中",
  done: "已完成"
};

type View =
  | { kind: "info" }
  | { kind: "notes" }
  | { kind: "characters" }
  | { kind: "styles" }
  | { kind: "foreshadows" }
  | { kind: "storylines" }
  | { kind: "materials" }
  | { kind: "overview" }
  | { kind: "volume"; volumeId: string }
  | { kind: "detail"; chapterId: string }
  | { kind: "edit"; chapterId: string };

export default function StoryWorkspacePage({ storyId }: { storyId: string }) {
  const [detail, setDetail] = useState<StoryDetail | null>(null);
  const [tree, setTree] = useState<OutlineTree | null>(null);
  const [view, setView] = useState<View>({ kind: "info" });
  const [error, setError] = useState("");
  const [treeHidden, setTreeHidden] = useState(() => localStorage.getItem("st-tree-hide") === "1");
  const [loading, setLoading] = useState(true);
  /** 卷级折叠：volumeId → 是否收起其章节列表（默认展开；切故事重置） */
  const [volCollapsed, setVolCollapsed] = useState<Record<string, boolean>>({});
  /** 卷页/章细纲页右侧便签栏收起（持久化） */
  const [volRailHidden, setVolRailHidden] = useState(() => localStorage.getItem("st-vn-hide") === "1");
  const [chRailHidden, setChRailHidden] = useState(() => localStorage.getItem("st-cn-hide") === "1");
  /** 卷页/章细纲页右栏宽度（可拖，240–560，持久化） */
  const clampRailW = (w: number) => Math.min(560, Math.max(240, Math.round(Number.isFinite(w) ? w : 300)));
  const [volRailW, setVolRailW] = useState(() => clampRailW(Number(localStorage.getItem("st-vn-w") || 300)));
  const [chRailW, setChRailW] = useState(() => clampRailW(Number(localStorage.getItem("st-cn-w") || 300)));
  const volDrag = useRef<{ startX: number; startW: number } | null>(null);
  const chDrag = useRef<{ startX: number; startW: number } | null>(null);

  const bindRailDrag = (
    ref: MutableRefObject<{ startX: number; startW: number } | null>,
    getW: () => number,
    setW: (w: number) => void
  ) => (e: ReactMouseEvent) => {
    e.preventDefault();
    ref.current = { startX: e.clientX, startW: getW() };
    const onMove = (ev: MouseEvent) => {
      if (!ref.current) return;
      setW(clampRailW(ref.current.startW + (ref.current.startX - ev.clientX)));
    };
    const onUp = () => {
      ref.current = null;
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
    };
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
  };

  const loadAll = async () => {
    const [d, t] = await Promise.all([
      storyApi.get(storyId),
      outlineApi.tree(storyId).catch(() => ({ volumes: [] }))
    ]);
    setDetail(d);
    setTree(t);
  };

  useEffect(() => {
    (async () => {
      try {
        await loadAll();
      } catch (e) {
        setError((e as Error).message);
      } finally {
        setLoading(false);
      }
    })();
  }, [storyId]);

  const refreshTree = async () => {
    const t = await outlineApi.tree(storyId).catch(() => ({ volumes: [] }));
    setTree(t);
  };

  const refreshDetail = async () => {
    const d = await storyApi.get(storyId);
    setDetail(d);
  };

  const onChanged = async () => {
    await refreshTree();
    await refreshDetail();
  };

  const toggleTree = () => setTreeHidden((v) => {
    localStorage.setItem("st-tree-hide", v ? "0" : "1");
    return !v;
  });

  useEffect(() => { localStorage.setItem("st-vn-hide", volRailHidden ? "1" : "0"); }, [volRailHidden]);
  useEffect(() => { localStorage.setItem("st-cn-hide", chRailHidden ? "1" : "0"); }, [chRailHidden]);
  useEffect(() => { localStorage.setItem("st-vn-w", String(volRailW)); }, [volRailW]);
  useEffect(() => { localStorage.setItem("st-cn-w", String(chRailW)); }, [chRailW]);

  if (loading) return <div className="content"><div className="empty"><span className="spinner" />加载中…</div></div>;
  if (!detail) return <div className="content"><div className="notice error">{error || "故事不存在"}</div></div>;

  const story = detail.story;
  const volumes = tree?.volumes ?? [];
  const allChapters = volumes.flatMap((v) => v.chapters);

  const isVolActive = (volId: string) => view.kind === "volume" && view.volumeId === volId;
  // 简易模式：故事管理/伏笔管理收进「⚙️ 高级」折叠；完整模式照旧直接展示
  const isSimple = story.mode === "simple";
  const storylinesItem = (
    <div
      key="sl"
      className={`tree-ch ${view.kind === "storylines" ? "active" : ""}`}
      onClick={() => setView({ kind: "storylines" })}
    >
      <span className="no">🧵</span>
      <span className="t">故事管理</span>
    </div>
  );
  const foreshadowsItem = (
    <div
      key="fs"
      className={`tree-ch ${view.kind === "foreshadows" ? "active" : ""}`}
      onClick={() => setView({ kind: "foreshadows" })}
    >
      <span className="no">📌</span>
      <span className="t">伏笔管理</span>
    </div>
  );

  return (
    <div style={{ display: "flex", flex: 1, minHeight: 0 }}>
      {/* 左侧：卷章树 */}
      {treeHidden && (
        <div className="sidebar-collapse" onClick={toggleTree} title="展开卷章树">☰</div>
      )}
      {!treeHidden && <aside className="sidebar">
        <div className="sidebar-section-title">故事 · {story.title || "未命名"}</div>
        <div
          className={`tree-ch ${view.kind === "info" ? "active" : ""}`}
          onClick={() => setView({ kind: "info" })}
        >
          <span className="no">📋</span>
          <span className="t">故事信息</span>
        </div>
        <div
          className={`tree-ch ${view.kind === "materials" ? "active" : ""}`}
          onClick={() => setView({ kind: "materials" })}
        >
          <span className="no">📥</span>
          <span className="t">参考资料</span>
        </div>
        {!isSimple && <>{storylinesItem}{foreshadowsItem}</>}
        <div
          className={`tree-ch ${view.kind === "characters" ? "active" : ""}`}
          onClick={() => setView({ kind: "characters" })}
        >
          <span className="no">👥</span>
          <span className="t">角色管理</span>
        </div>
        <div
          className={`tree-ch ${view.kind === "styles" ? "active" : ""}`}
          onClick={() => setView({ kind: "styles" })}
        >
          <span className="no">🎨</span>
          <span className="t">文风管理</span>
        </div>
        <div
          className={`tree-ch ${view.kind === "notes" ? "active" : ""}`}
          onClick={() => setView({ kind: "notes" })}
        >
          <span className="no">📝</span>
          <span className="t">灵感便签</span>
        </div>
        <div
          className={`tree-ch ${view.kind === "overview" ? "active" : ""}`}
          onClick={() => setView({ kind: "overview" })}
        >
          <span className="no">🗺️</span>
          <span className="t">大纲总览</span>
          {story.status === "outline_draft" && <span className="badge draft">草稿</span>}
          {story.status === "outline_confirmed" && <span className="badge confirmed">已确认</span>}
        </div>

        {isSimple && (
          <details className="sidebar-group" style={{ margin: "2px 0 6px" }}>
            <summary style={{ cursor: "pointer", fontSize: 12, padding: "4px 10px", color: "var(--text-dim)", listStyle: "none" }}>
              ⚙️ 高级 <span style={{ fontSize: 11, opacity: 0.7 }}>▾</span>
            </summary>
            {storylinesItem}
            {foreshadowsItem}
          </details>
        )}

        {(() => {
          const flatMode = story.architecture !== "volumes";
          const display = flatMode
            ? [{ id: "__flat__", story_id: story.id, vol_no: 0, title: "", chapter_from: 1, chapter_to: Math.max(1, allChapters.length), theme: "", summary: "", status: "draft" as const, created_at: 0, chapters: allChapters }]
            : volumes;
          return display.map((v) => {
            const isFlat = flatMode && v.id === "__flat__";
            const isCollapsed = volCollapsed[v.id] === true;
            return (
              <div key={v.id}>
                <div
                  className={`tree-vol ${!isFlat && isVolActive(v.id) ? "active" : ""}`}
                  onClick={isFlat ? () => setVolCollapsed((c) => ({ ...c, [v.id]: !(c[v.id] === true) })) : () => setView({ kind: "volume", volumeId: v.id })}
                  title={isFlat ? (isCollapsed ? "点击展开章节列表" : "点击收起章节列表") : "点击查看/编辑本卷总纲"}
                  style={isFlat ? { cursor: "pointer" } : undefined}
                >
                  {v.chapters.length > 0 && (
                    <span
                      className="tree-chev"
                      title={isCollapsed ? "展开" : "收起"}
                      onClick={(e) => {
                        e.stopPropagation();
                        setVolCollapsed((c) => ({ ...c, [v.id]: !isCollapsed }));
                      }}
                    >{isCollapsed ? "▸" : "▾"}</span>
                  )}
                  {isFlat ? (
                    <span style={{ fontWeight: 700, fontSize: 13, color: "var(--text-dim)" }}>
                      {story.architecture === "flow" ? "📄 全文" : "📖 章节"} · {v.chapters.length} 章
                    </span>
                  ) : (
                    <>{v.vol_no}卷 · {v.title || "未命名卷"}</>
                  )}
                  {!isFlat && v.chapters.length === 0 && <span style={{ color: "var(--text-faint)", fontWeight: 400 }}>（粗略）</span>}
                  {!isFlat && v.chapters.length > 0 && <span className={`dot ${v.status}`} style={{ marginLeft: 6 }} />}
                </div>
                {!isCollapsed && v.chapters.map((ch) => (
                  <div
                    key={ch.id}
                    className={`tree-ch ${view.kind === "detail" && view.chapterId === ch.id ? "active" : ""}${view.kind === "edit" && view.chapterId === ch.id ? " active" : ""}`}
                    onClick={() => setView({ kind: "detail", chapterId: ch.id })}
                  >
                    <span className="no">{ch.chapter_no}</span>
                    <span className="t">{ch.title || "未命名章"}</span>
                    <span className={`dot ${ch.status}`} title={ch.status === "confirmed" ? "已确认" : "草稿"} />
                    {ch.locked && <span title="🔒 已锁定定稿：重生成章纲时保留、后续规划以本章为事实依据" style={{ marginLeft: 2, fontSize: 11 }}>🔒</span>}
                    <button
                      className="tree-edit"
                      title="编辑正文"
                      onClick={(e) => {
                        e.stopPropagation();
                        setView({ kind: "edit", chapterId: ch.id });
                      }}
                    >✏️</button>
                  </div>
                ))}
              </div>
            );
          });
        })()}

        <div className="sidebar-section-title">
          工具
          <button className="sidebar-fold" onClick={toggleTree} title="收起卷章树（写正文时可收起）">«</button>
        </div>
      </aside>}

      {/* 中间主区 */}
      <div className="content">
        {error && <div className="notice error">{error}</div>}

        <div style={{ display: "flex", alignItems: "center", marginBottom: 14, gap: 10 }}>
          <h2 style={{ fontSize: 17 }}>
            {story.title || "（未命名故事）"}
            <span className="badge faint" style={{ marginLeft: 10, verticalAlign: "2px" }}>
              {STATUS_LABEL[story.status] ?? story.status}
            </span>
          </h2>
          <div style={{ flex: 1 }} />
          <button
            className="btn sm"
            onClick={() => void exportImportApi.exportStory(storyId).catch((e) => setError((e as Error).message))}
            title="导出此项目为 zip"
          >导出</button>
          <a
            className="btn sm"
            href={`#/story/${storyId}`}
            style={{ textDecoration: "none" }}
          >刷新</a>
        </div>

        {view.kind === "info" && <StoryInfoPanel detail={detail} onChanged={refreshDetail} />}

        {view.kind === "notes" && <NotesPanel storyId={storyId} />}

        {view.kind === "characters" && <CharactersPanel storyId={storyId} story={story} />}

        {view.kind === "styles" && <StoryStylesPanel storyId={storyId} />}

        {view.kind === "overview" && (
          <OverviewPanel
            storyId={storyId}
            story={story}
            tree={tree ?? { volumes: [] }}
            onChanged={onChanged}
            onOpenVolume={(volId) => setView({ kind: "volume", volumeId: volId })}
          />
        )}

        {view.kind === "foreshadows" && (
          <ForeshadowPanel
            storyId={storyId}
            onOpenChapter={(chapterId) => setView({ kind: "detail", chapterId })}
          />
        )}

        {view.kind === "storylines" && <StorylinesPanel storyId={storyId} />}

        {view.kind === "materials" && (
          <MaterialsStudioPanel storyId={storyId} onChanged={onChanged} />
        )}

        {view.kind === "volume" && (
          <div style={{ display: "flex", gap: 0, alignItems: "stretch" }}>
            <div style={{ flex: 1, minWidth: 0, paddingRight: 6 }}>
              <VolumePanel
                story={story}
                tree={tree ?? { volumes: [] }}
                volumeId={view.volumeId}
                onChanged={onChanged}
                onOpenChapter={(chapterId) => setView({ kind: "detail", chapterId })}
                onOpenEdit={(chapterId) => setView({ kind: "edit", chapterId })}
              />
            </div>
            {(() => {
              const v = volumes.find((x) => x.id === view.volumeId);
              if (!v) return null;
              return volRailHidden ? (
                <div className="rail-reopen">
                  <button className="btn sm" title="展开本卷便签" onClick={() => setVolRailHidden(false)}>📌 便签</button>
                </div>
              ) : (
                <>
                  <div className="notes-resizer" title="拖动调整便签栏宽度（240–560）" onMouseDown={bindRailDrag(volDrag, () => volRailW, setVolRailW)} />
                  <aside className="page-notes-rail" style={{ width: volRailW, alignSelf: "flex-start" }}>
                    <VolumeNotes
                      storyId={story.id}
                      volumeId={v.id}
                      label={`${v.vol_no}卷${v.title ? " · " + v.title : ""}`}
                      rail
                      onHide={() => setVolRailHidden(true)}
                    />
                  </aside>
                </>
              );
            })()}
          </div>
        )}

        {view.kind === "detail" && (() => {
          const c = allChapters.find((x) => x.id === view.chapterId) ?? null;
          return (
            <ChapterPage
              story={story}
              chapter={c}
              chapterId={view.chapterId}
              onEdit={() => setView({ kind: "edit", chapterId: view.chapterId })}
              onChanged={onChanged}
            />
          );
        })()}

        {view.kind === "edit" && (
          <ChapterEditor
            chapterId={view.chapterId}
            title={allChapters.find((c) => c.id === view.chapterId)?.title ?? ""}
            onBack={() => setView({ kind: "detail", chapterId: view.chapterId })}
          />
        )}
      </div>
    </div>
  );
}
