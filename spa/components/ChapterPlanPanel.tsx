"use client";

import { useEffect, useState } from "react";
import { chapterPlanApi } from "../api/client";
import PlanEditor from "./PlanEditor";
import type { Chapter, ChapterPlan } from "../types";

/**
 * 章节页的“章节细纲”面板：只认新章纲/事件（plan）。
 * 旧 DetailPanel 已从主工作台退场；这里不再展示策划卡/场次/剧情点。
 */
export default function ChapterPlanPanel({
  chapter,
  chapterId,
  onChanged
}: {
  chapter: Chapter | null;
  chapterId: string;
  onChanged: () => Promise<void>;
}) {
  const [plan, setPlan] = useState<ChapterPlan | null>(chapter?.plan ?? null);
  const [busy, setBusy] = useState(false);
  const [editorOpen, setEditorOpen] = useState(false);
  const [msg, setMsg] = useState<{ kind: "success" | "warn" | "error"; text: string } | null>(null);

  useEffect(() => {
    setPlan(chapter?.plan ?? null);
  }, [chapterId, chapter?.plan]);

  const generate = async (force = false) => {
    if (!chapter || busy) return;
    if (force && !window.confirm(
      "重推会用新结果覆盖当前章纲/事件（正文不动）。\n\n生成会以顶部「章设定」里的本章概要为最高约束。确定继续？"
    )) return;
    setBusy(true);
    setMsg(null);
    try {
      const r = await chapterPlanApi.generateChapter(chapterId);
      setPlan(r.result.plan);
      const warnings = r.result.warnings ?? [];
      setMsg({
        kind: warnings.length ? "warn" : "success",
        text: `章纲已生成${warnings.length ? `，有 ${warnings.length} 条提示：${warnings.slice(0, 3).join("；")}` : "。"}`
      });
      await onChanged();
    } catch (e) {
      setMsg({ kind: "error", text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="card">
        <div className="card-title">
          🧭 章纲 / 事件
          <span className="badge faint">{plan ? `${plan.events.length} 个事件` : "未生成"}</span>
          <span style={{ flex: 1 }} />
          {plan && (
            <button className="btn sm" onClick={() => setEditorOpen(true)} disabled={busy}>
              ✏️ 编辑章纲
            </button>
          )}
          <button
            className={`btn sm ${plan ? "" : "primary"}`}
            onClick={() => void generate(!!plan)}
            disabled={busy || !chapter}
            title="以本章概要为最高约束，重推章纲/事件（不生成正文）"
          >
            {busy ? "推演中…" : plan ? "♻️ 重推" : "⚡ 生成章纲"}
          </button>
        </div>
        <div className="card-sub">
          章节细纲只保留这一套。先在顶部「章设定」改本章概要，再生成/重推；生成结果可在这里改。
        </div>

        {msg && (
          <div className={`notice ${msg.kind}`} style={{ whiteSpace: "pre-line", marginBottom: 10 }}>
            {msg.text}
          </div>
        )}

        {!plan ? (
          <div className="empty" style={{ padding: "24px 0" }}>
            本章还没有章纲/事件。点上方「⚡ 生成章纲」按本章概要推演。
          </div>
        ) : (
          <div style={{ display: "grid", gap: 10 }}>
            <div style={{ fontSize: 14, lineHeight: 1.7 }}><b>章纲</b>：{plan.summary}</div>
            <div style={{ display: "flex", gap: 12, flexWrap: "wrap", fontSize: 12, color: "var(--text-dim)" }}>
              {plan.pov ? <span>视角：{plan.pov}</span> : null}
              <span>目标：{plan.target_words || chapter?.word_target || 3000} 字</span>
              {plan.beat_ref ? <span>节点：{plan.beat_ref}</span> : null}
            </div>
            {(plan.turn || plan.cost || plan.hook || plan.info_gap) && (
              <div style={{ fontSize: 12, lineHeight: 1.7, color: "var(--text-dim)", borderLeft: "2px solid var(--accent)", paddingLeft: 8 }}>
                {plan.turn ? <div>局面：{plan.turn}</div> : null}
                {plan.cost ? <div>代价：{plan.cost}</div> : null}
                {plan.hook ? <div>章末落点：{plan.hook}</div> : null}
                {plan.info_gap ? <div>信息差：{plan.info_gap}</div> : null}
              </div>
            )}
            <div style={{ display: "grid", gap: 6 }}>
              {plan.events.map((e, i) => (
                <div key={i} style={{ fontSize: 13, lineHeight: 1.6, borderLeft: "2px solid var(--border)", paddingLeft: 8 }}>
                  <div>
                    <span className={`tag ${e.weight === "重点" ? "confirmed" : ""}`}>{e.weight}</span>{" "}
                    <b>{e.what}</b>
                  </div>
                  {(e.where || (e.who?.length ?? 0) > 0) && (
                    <div style={{ fontSize: 12, color: "var(--text-dim)" }}>
                      {e.where ? `📍 ${e.where}` : ""}{e.where && e.who?.length ? " · " : ""}
                      {e.who?.length ? `在场：${e.who.join("、")}` : ""}
                    </div>
                  )}
                  {(e.goal || e.obstacle || e.cost || e.payoff) && (
                    <div style={{ fontSize: 12, color: "var(--text-dim)" }}>
                      {e.goal ? `🎯 ${e.goal}` : ""}{e.obstacle ? `　🛡 ${e.obstacle}` : ""}{e.cost ? `　💧 ${e.cost}` : ""}{e.payoff ? `　🎁 ${e.payoff}` : ""}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {editorOpen && plan && chapter && (
        <PlanEditor
          chapter={{ ...chapter, plan }}
          onClose={() => setEditorOpen(false)}
          onSaved={(saved, warnings) => {
            setPlan(saved);
            setEditorOpen(false);
            setMsg({
              kind: warnings.length ? "warn" : "success",
              text: `章纲已保存${warnings.length ? `；提示：${warnings.slice(0, 3).join("；")}` : "。"}`
            });
            void onChanged();
          }}
        />
      )}
    </>
  );
}
