import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type MutableRefObject } from "react";
import { outlineApi, storyApi } from "../api/client";
import type { StoryDetail, OutlineTree } from "../types";
import StoryInfoPanel from "../components/StoryInfoPanel";
import OverviewPanel from "../components/OverviewPanel";
import VolumePanel from "../components/VolumePanel";
import dynamic from "next/dynamic";
const ChapterEditor = dynamic(() => import("../components/ChapterEditor"), { ssr: false });
import CharactersPanel from "../components/CharactersPanel";
import VolumeNotes from "../components/VolumeNotes";
import ForeshadowPanel from "../components/ForeshadowPanel";
import DesignStudioPanel from "../components/DesignStudioPanel";
import AssistantPanel from "../components/AssistantPanel";
import StorylinesPanel from "../components/StorylinesPanel";
import ChapterPage from "../components/ChapterPage";
import ChapterModifyMode from "../components/ChapterModifyMode";
import type { ChapterModifyModeHandle } from "../components/ChapterModifyMode";
import ChapterLockButton from "../components/ChapterLockButton";
import { useJobs, useJobEndRefresh } from "../hooks/useJobs";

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
  | { kind: "characters" }
  | { kind: "foreshadows" }
  | { kind: "storylines" }
  | { kind: "materials" }
  | { kind: "assistant" }
  | { kind: "overview" }
  | { kind: "volume"; volumeId: string }
  | { kind: "detail"; chapterId: string }
  | { kind: "modify"; chapterId: string }
  | { kind: "edit"; chapterId: string };

export default function StoryWorkspacePage({ storyId }: { storyId: string }) {
  const [detail, setDetail] = useState<StoryDetail | null>(null);
  const [tree, setTree] = useState<OutlineTree | null>(null);
  const [view, setViewState] = useState<View>({ kind: "info" });
  const viewRef = useRef(view);
  viewRef.current = view;
  const modifyRef = useRef<ChapterModifyModeHandle | null>(null);
  const modifyGuardActiveRef = useRef(false);
  const suppressPopRef = useRef(false);
  const [pendingView, setPendingView] = useState<View | null>(null);
  const [guardSaving, setGuardSaving] = useState(false);
  const [guardError, setGuardError] = useState("");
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

  const jobs = useJobs();
  const anyStoryJobRunning = jobs.some((j) => j.storyId === storyId);
  // 任意本故事后台任务结束（切页返回后仍在跑）时刷新卷章树/故事信息
  useJobEndRefresh(anyStoryJobRunning, async () => {
    await loadAll();
  });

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

  /** 网页内导航统一走这里：修改模式有未保存内容时先拦截并弹保存/不保存确认。 */
  const navigate = (next: View) => {
    const current = viewRef.current;
    const sameModifyChapter = current.kind === "modify" && next.kind === "modify" && next.chapterId === current.chapterId;
    if (current.kind === "modify" && !sameModifyChapter && modifyRef.current?.isDirty()) {
      setGuardError("");
      setPendingView(next);
      return;
    }
    setViewState(next);
  };

  // 修改模式期间在历史里加一层“同 URL”哨兵，浏览器后退先落到这层，
  // 从而能在真正离开前弹保存确认；普通应用内离开时再把这层退掉。
  useEffect(() => {
    if (view.kind === "modify") {
      if (!modifyGuardActiveRef.current) {
        window.history.pushState({ ...(window.history.state ?? {}), stModifyGuard: true }, "", window.location.href);
        modifyGuardActiveRef.current = true;
      }
    } else if (modifyGuardActiveRef.current) {
      modifyGuardActiveRef.current = false;
      suppressPopRef.current = true;
      window.history.back();
    }
  }, [view.kind]);

  useEffect(() => {
    const onPop = () => {
      if (suppressPopRef.current) {
        suppressPopRef.current = false;
        return;
      }
      const current = viewRef.current;
      if (current.kind !== "modify") return;
      const target: View = { kind: "edit", chapterId: current.chapterId };
      if (modifyRef.current?.isDirty()) {
        // 先补回一层同 URL 哨兵，避免弹窗期间再按后退直接离开故事页。
        window.history.pushState({ ...(window.history.state ?? {}), stModifyGuard: true }, "", window.location.href);
        modifyGuardActiveRef.current = true;
        setGuardError("");
        setPendingView(target);
      } else {
        modifyGuardActiveRef.current = false;
        setViewState(target);
      }
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const guardSaveAndLeave = async () => {
    if (!pendingView || guardSaving) return;
    setGuardSaving(true);
    setGuardError("");
    const res = await modifyRef.current?.save();
    if (res?.ok) {
      const target = pendingView;
      setPendingView(null);
      setViewState(target);
    } else {
      setGuardError(res?.message || "保存失败，未离开。");
    }
    setGuardSaving(false);
  };

  const guardDiscardAndLeave = () => {
    if (!pendingView || guardSaving) return;
    modifyRef.current?.discardDraft();
    const target = pendingView;
    setPendingView(null);
    setViewState(target);
  };

  const guardCancel = () => {
    if (guardSaving) return;
    setPendingView(null);
    setGuardError("");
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
  // 编辑器书眉用：当前章所属卷（仅卷/章架构下显示）
  const editChapter = view.kind === "edit" ? allChapters.find((c) => c.id === view.chapterId) ?? null : null;
  const editVol = editChapter ? volumes.find((v) => v.chapters.some((c) => c.id === editChapter.id)) : undefined;
  const editVolTitle = editVol && story.architecture === "volumes"
    ? `${editVol.vol_no}卷${editVol.title ? " " + editVol.title : ""}`
    : "";

  const isVolActive = (volId: string) => view.kind === "volume" && view.volumeId === volId;
  // 简易模式：故事管理/伏笔管理收进「⚙️ 高级」折叠；完整模式照旧直接展示
  const isSimple = story.mode === "simple";
  const storylinesItem = (
    <div
      key="sl"
      className={`tree-ch ${view.kind === "storylines" ? "active" : ""}`}
      onClick={() => navigate({ kind: "storylines" })}
    >
      <span className="no">🧵</span>
      <span className="t">故事管理</span>
    </div>
  );
  const foreshadowsItem = (
    <div
      key="fs"
      className={`tree-ch ${view.kind === "foreshadows" ? "active" : ""}`}
      onClick={() => navigate({ kind: "foreshadows" })}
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
          onClick={() => navigate({ kind: "info" })}
        >
          <span className="no">📋</span>
          <span className="t">故事信息</span>
        </div>
        <div
          className={`tree-ch ${view.kind === "materials" ? "active" : ""}`}
          onClick={() => navigate({ kind: "materials" })}
        >
          <span className="no">📥</span>
          <span className="t">设计稿导入</span>
        </div>
        <div
          className={`tree-ch ${view.kind === "assistant" ? "active" : ""}`}
          onClick={() => navigate({ kind: "assistant" })}
        >
          <span className="no">🤖</span>
          <span className="t">AI 助手</span>
        </div>
        {!isSimple && <>{storylinesItem}{foreshadowsItem}</>}
        <div
          className={`tree-ch ${view.kind === "characters" ? "active" : ""}`}
          onClick={() => navigate({ kind: "characters" })}
        >
          <span className="no">👥</span>
          <span className="t">角色管理</span>
        </div>
        <div
          className={`tree-ch ${view.kind === "overview" ? "active" : ""}`}
          onClick={() => navigate({ kind: "overview" })}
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
                  onClick={isFlat ? () => setVolCollapsed((c) => ({ ...c, [v.id]: !(c[v.id] === true) })) : () => navigate({ kind: "volume", volumeId: v.id })}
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
                </div>
                {!isCollapsed && v.chapters.map((ch) => (
                  <div
                    key={ch.id}
                    className={`tree-ch ${view.kind === "detail" && view.chapterId === ch.id ? "active" : ""}${(view.kind === "edit" || view.kind === "modify") && view.chapterId === ch.id ? " active" : ""}`}
                    onClick={() => navigate(view.kind === "modify" ? { kind: "modify", chapterId: ch.id } : { kind: "detail", chapterId: ch.id })}
                  >
                    <span className="no">{ch.chapter_no}</span>
                    <span
                      className={`st-dot ${ch.status === "confirmed" ? "ok" : "draft"}`}
                      title={ch.status === "confirmed" ? "已确认" : "草稿"}
                    />
                    <span className="t">{ch.title || "未命名章"}</span>
                    {ch.attributes?.[0] && (
                      <span className="st-tag" title={ch.attributes.join(" / ")}>{ch.attributes[0]}</span>
                    )}
                    <ChapterLockButton
                      compact
                      chapterId={ch.id}
                      locked={ch.locked}
                      settingsLocked={ch.settings_locked}
                      onChanged={onChanged}
                    />
                    {view.kind !== "modify" && (
                      <button
                        className="tree-edit"
                        title="编辑正文"
                        onClick={(e) => {
                          e.stopPropagation();
                          navigate({ kind: "edit", chapterId: ch.id });
                        }}
                      >✏️</button>
                    )}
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
      <div className="content" style={view.kind === "modify" ? { padding: 0 } : undefined}>
        {error && <div className="notice error">{error}</div>}

        {view.kind !== "modify" && <div style={{ display: "flex", alignItems: "center", marginBottom: 14, gap: 10 }}>
          <h2 style={{ fontSize: 17 }}>
            {story.title || "（未命名故事）"}
            <span className="badge faint" style={{ marginLeft: 10, verticalAlign: "2px" }}>
              {STATUS_LABEL[story.status] ?? story.status}
            </span>
          </h2>
          <div style={{ flex: 1 }} />
          <a
            className="btn sm"
            href={`#/story/${storyId}`}
            style={{ textDecoration: "none" }}
          >刷新</a>
        </div>}

        {view.kind === "info" && <StoryInfoPanel detail={detail} onChanged={refreshDetail} />}

        {view.kind === "characters" && <CharactersPanel storyId={storyId} story={story} />}

        {view.kind === "overview" && (
          <OverviewPanel
            storyId={storyId}
            story={story}
            tree={tree ?? { volumes: [] }}
            onChanged={onChanged}
            onOpenVolume={(volId) => navigate({ kind: "volume", volumeId: volId })}
          />
        )}

        {view.kind === "foreshadows" && (
          <ForeshadowPanel
            storyId={storyId}
            onOpenChapter={(chapterId) => navigate({ kind: "detail", chapterId })}
          />
        )}

        {view.kind === "storylines" && <StorylinesPanel storyId={storyId} />}

        {view.kind === "materials" && (
          <DesignStudioPanel storyId={storyId} storyTitle={story.title || ""} hasStructure={(tree?.volumes?.length ?? 0) > 0} onChanged={onChanged} />
        )}

        {view.kind === "assistant" && (
          <AssistantPanel storyId={storyId} onChanged={onChanged} />
        )}

        {view.kind === "volume" && (
          <div style={{ display: "flex", gap: 0, alignItems: "stretch" }}>
            <div style={{ flex: 1, minWidth: 0, paddingRight: 6 }}>
              <VolumePanel
                story={story}
                tree={tree ?? { volumes: [] }}
                volumeId={view.volumeId}
                onChanged={onChanged}
                onOpenChapter={(chapterId) => navigate({ kind: "detail", chapterId })}
                onOpenEdit={(chapterId) => navigate({ kind: "edit", chapterId })}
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
              onEdit={() => navigate({ kind: "edit", chapterId: view.chapterId })}
              onChanged={onChanged}
            />
          );
        })()}

        {view.kind === "modify" && (() => {
          const c = allChapters.find((x) => x.id === view.chapterId) ?? null;
          return (
            <ChapterModifyMode
              key={view.chapterId}
              ref={modifyRef}
              chapterId={view.chapterId}
              chapter={c}
              onExit={() => navigate({ kind: "edit", chapterId: view.chapterId })}
            />
          );
        })()}

        {view.kind === "edit" && (
          <ChapterEditor
            key={view.chapterId}
            chapterId={view.chapterId}
            title={allChapters.find((c) => c.id === view.chapterId)?.title ?? ""}
            bookTitle={story.title || ""}
            volTitle={editVolTitle}
            onBack={() => navigate({ kind: "detail", chapterId: view.chapterId })}
            onModify={() => navigate({ kind: "modify", chapterId: view.chapterId })}
            onChanged={onChanged}
          />
        )}
      </div>

      {pendingView && (
        <div
          className="modal-mask"
          style={{ zIndex: 1200 }}
          onMouseDown={(e) => { if (e.target === e.currentTarget) guardCancel(); }}
        >
          <div
            className="card"
            style={{ width: 460, maxWidth: "92vw", marginBottom: 0 }}
            onMouseDown={(e) => e.stopPropagation()}
          >
            <div className="card-title">有未保存的修改</div>
            <div className="card-sub" style={{ marginBottom: 10 }}>
              修改模式里的正文还没保存。要保存后再离开吗？
            </div>
            {guardError && <div className="notice error" style={{ marginBottom: 10 }}>{guardError}</div>}
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", flexWrap: "wrap" }}>
              <button className="btn sm" disabled={guardSaving} onClick={guardCancel}>取消</button>
              <button className="btn sm danger" disabled={guardSaving} onClick={guardDiscardAndLeave}>不保存离开</button>
              <button className="btn sm primary" disabled={guardSaving} onClick={() => void guardSaveAndLeave()}>
                {guardSaving ? "保存中…" : "保存并离开"}
              </button>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}
