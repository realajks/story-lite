import { useEffect, useState } from "react";
import { outlineApi, settingsApi, storyApi } from "../api/client";
import PlanAskModal from "./PlanAskModal";
import { useJobs, jobBusy } from "../hooks/useJobs";
import type { OutlineTree, Story } from "../types";

export default function OverviewPanel({
  storyId,
  story,
  tree,
  onChanged,
  onOpenVolume
}: {
  storyId: string;
  story: Story;
  tree: OutlineTree;
  onChanged: () => Promise<void>;
  onOpenVolume: (volumeId: string) => void;
}) {
  const [generating, setGenerating] = useState(false);
  const jobs = useJobs();
  const busyPlan = jobBusy(jobs, { storyId }); // 规划类任意任务在跑（整书大纲/卷章目/细纲）
  const [msg, setMsg] = useState<{ kind: "info" | "error" | "success" | "warn"; text: string } | null>(null);
  const [askOpen, setAskOpen] = useState(false);
  const [pendingIntent, setPendingIntent] = useState<string | undefined>(undefined);
  // 生成前问答总开关（默认开）；从设置读取，保存后其它页面即时反映
  const [planAsk, setPlanAsk] = useState(true);
  useEffect(() => { void settingsApi.get().then((s) => setPlanAsk(s.planAsk !== false)).catch(() => { /* ignore */ }); }, []);
  // 计划分卷数（volumes 架构）
  const [planVolInput, setPlanVolInput] = useState("");
  const [savingPlan, setSavingPlan] = useState(false);
  const savePlanVol = async () => {
    const n = Math.round(Number(planVolInput));
    if (planVolInput.trim() && (!Number.isFinite(n) || n < 1 || n > 30)) { setMsg({ kind: "error", text: "计划卷数需为 1–30 的整数，或留空让 AI 自定。" }); return; }
    setSavingPlan(true);
    try {
      await storyApi.update(storyId, { planned_volumes: planVolInput.trim() ? n : undefined });
      setPlanVolInput("");
      setMsg({ kind: "success", text: planVolInput.trim() ? `已保存计划分 ${n} 卷（下次生成大纲生效）。` : "已清除计划卷数（AI 自定）。" });
      await onChanged();
    } catch (e) {
      setMsg({ kind: "error", text: (e as Error).message });
    } finally {
      setSavingPlan(false);
    }
  };
  const addVol = async () => {
    try {
      const r = await outlineApi.addVolume(storyId);
      setMsg({ kind: "success", text: `已新增第 ${(r.volume as { vol_no: number }).vol_no} 卷（空卷）。进该卷填卷主题/总纲/字数/章数后点「重生成卷章目」。` });
      await onChanged();
    } catch (e) {
      setMsg({ kind: "error", text: (e as Error).message });
    }
  };
  /** 点生成：有旧大纲先确认作废（便签提升、伏笔/角色经历删除）→ 问答开关开着弹问答、关着直接生成 */
  const clickGenerate = async () => {
    const hasOld = volumes.some((v) => v.chapters.length > 0);
    if (hasOld && !window.confirm(
      "重新生成会作废旧书全部卷/章大纲。\n\n" +
      "· 各卷/章便签（灵感）将提升到故事级，不会丢失\n" +
      "· 旧卷章的伏笔、角色经历将删除（随旧剧情作废）\n" +
      "· 旧正文/细纲仍留档可回滚\n\n" +
      "确定重新生成整书大纲？"
    )) return;
    let ask = true;
    try { const s = await settingsApi.get(); ask = s.planAsk !== false; setPlanAsk(ask); } catch { /* 保持现状 */ }
    if (ask) setAskOpen(true);
    else { setPendingIntent(undefined); void generate(); }
  };

  const volumes = tree.volumes ?? [];
  const generatedAt = typeof story.extra?.outline_generated_at === "number" ? story.extra.outline_generated_at : null;
  const outlineStale = Boolean(
    generatedAt && (
      (typeof story.updated_at === "number" && story.updated_at > generatedAt) ||
      volumes.some((v) =>
        (typeof v.updated_at === "number" && v.updated_at > generatedAt) ||
        v.chapters.some((c) => typeof c.updated_at === "number" && (c.updated_at as number) > generatedAt)
      )
    )
  );
  const generate = async () => {
    setGenerating(true);
    setMsg(null);
    try {
      const r = await outlineApi.generate(storyId, pendingIntent);
      const res = r.result as { story_title?: string; volumes?: unknown[]; warnings?: string[] };
      const warnings = Array.isArray(res.warnings) ? res.warnings : [];
      setMsg({
        kind: warnings.length ? "warn" : "success",
        text:
          `大纲生成完成：${res.story_title ?? "故事"}（${res.volumes?.length ?? 0} 卷，已细化各卷详细总纲并展开第一卷章目）。当前为草稿，可修改；未修改即视为同意。` +
          (warnings.length ? `\n\n提醒：\n${warnings.map((w) => `· ${w}`).join("\n")}` : "")
      });
      await onChanged();
    } catch (e) {
      setMsg({ kind: "error", text: (e as Error).message });
    } finally {
      setGenerating(false);
    }
  };

  const confirm = async () => {
    try {
      await outlineApi.confirm(storyId);
      setMsg({ kind: "success", text: "大纲已确认 ✓ 现在可以逐章生成细纲了。" });
      await onChanged();
    } catch (e) {
      setMsg({ kind: "error", text: (e as Error).message });
    }
  };

  return (
    <div>
      {msg && <div className={`notice ${msg.kind}`} style={{ whiteSpace: "pre-line" }}>{msg.text}</div>}

      <div className="card">
        <div className="card-title">
          大纲总览 · 各卷总纲
          <span className="badge faint">
            {story.architecture === "flow"
              ? "整篇 · 一次性全量输出"
              : story.architecture === "chapters"
                ? "单一章节 · 一次性规划全部章节"
                : "卷/章 · 每卷独立展开（卷内编号）"}
          </span>
        </div>
        <div className="card-sub">
          这里只看各卷的卷总纲（本卷剧情梗概），不展开具体章节。点下方任一卷卡片，进入该卷查看/编辑总纲、保存并让 AI 重生成章节。
          <br />
          规则：整篇/单一章节架构一次性输出全部章节；卷/章架构先生成卷骨架，各卷进入后按"计划章数/字数"逐卷展开。每卷章号独立（第 1 卷 第 1 章…、第 2 卷 第 1 章…）。
        </div>
        {outlineStale && (
          <div className="notice warn" style={{ marginBottom: 10 }}>
            ⚠️ 部分卷/章或故事信息在上次生成大纲之后被修改过。重新生成会按最新设定重建整树（旧卷章自动留档可回滚）。
          </div>
        )}
        {story.architecture === "volumes" && (
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginBottom: 10 }}>
            <span style={{ fontSize: 13, color: "var(--text-dim)" }}>📐 全书计划分</span>
            <input
              type="number" min={1} max={30}
              style={{ width: 70, padding: "4px 8px" }}
              value={planVolInput}
              onChange={(e) => setPlanVolInput(e.target.value)}
              placeholder={String(story.planned_volumes ?? "自定")}
              title="生成大纲时 AI 严格按此卷数分卷；留空=AI 按体量自定"
            />
            <span style={{ fontSize: 13, color: "var(--text-dim)" }}>卷</span>
            <button className="btn sm" onClick={() => void savePlanVol()} disabled={savingPlan}
              title="保存计划卷数（只影响下次生成大纲）">
              {savingPlan ? "保存中…" : "保存计划"}
            </button>
            {volumes.length > 0 && (
              <button className="btn sm" onClick={() => void addVol()} title="手动新增一卷（卷内暂空，进卷页填约束后展开）">＋ 手动加卷</button>
            )}
            <span className="ed-stat" style={{ fontSize: 12 }}>
              {story.planned_volumes ? `当前计划 ${story.planned_volumes} 卷` : "当前计划：AI 自定"} · 卷内章号独立互不影响
            </span>
          </div>
        )}
        <div style={{ display: "flex", gap: 10 }}>
          {story.status !== "outline_confirmed" && (
            <button className="btn primary" onClick={() => void clickGenerate()} disabled={generating || story.status === "outlining" || busyPlan}
              title={busyPlan ? "规划类任务进行中，请等待完成" : planAsk ? "生成前先问你的想法（可在 AI 设置关闭此问答）" : "问答已关闭：直接按当前信息生成"}>
              {generating || story.status === "outlining" ? "AI 生成中…（可能需 1–3 分钟）" : planAsk ? "⚡ 生成大纲（先问我的想法）" : "⚡ 直接生成大纲"}
            </button>
          )}
          {volumes.length > 0 && story.status === "outline_draft" && (
            <button className="btn green" onClick={confirm}>✓ 确认大纲（草稿 → 确认）</button>
          )}
        </div>
      </div>

      {askOpen && (
        <PlanAskModal
          storyId={storyId}
          kind="outline"
          title="整书卷/章大纲"
          onDone={(intent) => {
            setAskOpen(false);
            setPendingIntent(intent ?? undefined);
            void generate();
          }}
          onClose={() => setAskOpen(false)}
        />
      )}

      {volumes.length === 0 && !generating && story.status !== "outlining" && (
        <div className="empty">
          还没有大纲。点上方「生成大纲」，AI 会输出卷结构与各卷详细总纲（2000–3500 字/卷），并展开第一卷章目；其余卷进卷点「重生成卷章目」按总纲展开。
        </div>
      )}

      {volumes.length === 0 && story.status === "outlining" && (
        <div className="notice info"><span className="spinner" />AI 正在规划大纲（卷结构 → 各卷详细总纲 → 第一卷章目），约需 2–6 分钟（视卷数与模型），请稍候…</div>
      )}

      {volumes.length > 0 && (
        <div className="card">
          <div className="card-title">各卷总纲一览</div>
          {volumes.map((v) => (
            <div
              key={v.id}
              className="chapter-card card"
              style={{ marginBottom: 10, cursor: "pointer" }}
              onClick={() => onOpenVolume(v.id)}
            >
              <div className="head">
                <span className="ch-no">第 {v.vol_no} 卷</span>
                <span className="ch-title">{v.title || "未命名卷"}</span>
                <span className="badge faint">
                  第 {v.chapter_from}–{v.chapter_to} 章
                </span>
                <span className="badge faint" title="卷总纲字数：建议 2000–3500 字">总纲 {(v.summary ?? "").length} 字</span>
                {v.chapters.length > 0 ? (
                  <span className={`badge ${v.status === "confirmed" ? "confirmed" : "draft"}`}>
                    {v.chapters.length} 章 · {v.status === "confirmed" ? "已确认" : "草稿"}
                  </span>
                ) : (
                  <span className="badge draft">未展开章节</span>
                )}
                {(v.summary ?? "").length > 0 && (v.summary ?? "").length < 800 && (
                  <span className="badge draft" style={{ color: "var(--accent)" }} title="总纲偏薄，进卷点「AI 生成卷总纲」细化">偏薄</span>
                )}
                <span style={{ flex: 1 }} />
                <span style={{ fontSize: 12, color: "var(--text-faint)" }}>点击进入 →</span>
              </div>
              {v.theme && <div style={{ fontSize: 12, color: "var(--text-dim)", marginTop: 4 }}>卷主题：{v.theme}</div>}
              <div className="summary" style={{ marginTop: 6 }}>
                {(v.summary ?? "").length > 240 ? `${v.summary.slice(0, 240)}…` : (v.summary || "（暂无卷总纲，点击进入卷视图生成或编辑）")}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
