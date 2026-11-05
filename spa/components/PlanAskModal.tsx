"use client";

import { useEffect, useState } from "react";
import { planApi, type PlanQuestion, type PlanTurn } from "../api/client";

/**
 * 创作引导问答（生成前需求澄清）：
 * AI 首问必为开放题 → 根据你的回答再追问（开放/选择题）→ 完成后带着"你的想法"去生成。
 * 支持 跳过（直接生成）。
 */
export default function PlanAskModal({
  storyId, kind, volumeId, chapterId, title, onDone, onClose
}: {
  storyId: string;
  kind: "outline" | "volume" | "detail";
  volumeId?: string;
  chapterId?: string;
  title: string;
  /** intentText=整理好的你的想法(用于生成)；null=用户选择直接跳过 */
  onDone: (intentText: string | null) => void;
  onClose: () => void;
}) {
  const [ctx, setCtx] = useState("");
  const [question, setQuestion] = useState<PlanQuestion | null>(null);
  const [turns, setTurns] = useState<PlanTurn[]>([]);
  const [asked, setAsked] = useState(0);
  const [answer, setAnswer] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [finished, setFinished] = useState(false);

  const ask = async (ts: PlanTurn[], count: number) => {
    setBusy(true);
    setErr("");
    try {
      const r = await planApi.ask(storyId, { kind, volumeId, chapterId, asked: count, transcript: ts });
      if (r.error) { setErr(r.error); return; }
      if (r.context_summary) setCtx(r.context_summary);
      if (r.done || !r.question) {
        setQuestion(null);
        setFinished(true);
      } else {
        setQuestion(r.question);
        setAnswer("");
      }
    } catch (e) {
      setErr("问答服务暂时不可用：" + (e as Error).message);
      if (count === 0) {
        // 兜底：AI 起不来首问时给出默认开放首问，不阻断流程
        setQuestion({ id: "fallback1", type: "open", question: "你希望这次生成的内容做成什么样？先说说你的想法（题材走向/想强调的点/想避免的坑，任意形式都可以）：", choices: [] });
      } else {
        setFinished(true);
      }
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => { void ask([], 0); /* eslint-disable-next-line */ }, []);

  const submitAnswer = () => {
    if (!question || !answer.trim()) return;
    const nextTurns: PlanTurn[] = [
      ...turns,
      { role: "ai", text: question.question },
      { role: "user", text: answer.trim() }
    ];
    setTurns(nextTurns);
    const nextAsked = asked + 1;
    setAsked(nextAsked);
    void ask(nextTurns, nextAsked);
  };

  const intentText = (): string =>
    turns.map((t, i) => `${t.role === "ai" ? `【第${Math.floor(i / 2) + 1}问】` : "你的回答"} ${t.text}`).join("\n");

  return (
    <div className="modal-mask">
      <div className="sticker-modal" style={{ width: 620, maxWidth: "94vw" }} onClick={(e) => e.stopPropagation()}>
        <div className="sticker-modal-head">💬 创作引导 · {title}</div>

        {ctx && (
          <div style={{ border: "1px dashed var(--border)", borderRadius: 8, padding: "8px 10px", marginBottom: 10, maxHeight: 110, overflowY: "auto", fontSize: 12, color: "var(--text-dim)", whiteSpace: "pre-wrap" }}>
            <b>AI 已了解（上下文）</b>
            {ctx}
          </div>
        )}
        {err && <div className="notice error" style={{ marginBottom: 8 }}>{err}</div>}

        {finished ? (
          <div style={{ fontSize: 14, lineHeight: 1.8 }}>
            <div style={{ marginBottom: 8 }}>✅ 已收集你的想法：</div>
            {turns.length === 0 ? (
              <div className="ed-stat" style={{ marginBottom: 8 }}>（你没有回答任何问题）</div>
            ) : (
              <div style={{ maxHeight: 220, overflowY: "auto", border: "1px solid var(--border)", borderRadius: 8, padding: 10, background: "var(--bg)", whiteSpace: "pre-wrap", marginBottom: 10 }}>
                {intentText()}
              </div>
            )}
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
              <button className="btn sm" onClick={onClose}>取消</button>
              <button className="btn sm" onClick={() => onDone(null)} title="不采纳问答内容，按 AI 自己的理解生成">↪ 直接生成（跳过）</button>
              <button className="btn sm primary" onClick={() => onDone(intentText())}>开始生成（采纳我的想法）</button>
            </div>
          </div>
        ) : question ? (
          <div>
            <div style={{ fontWeight: 600, marginBottom: 6, fontSize: 14 }}>
              {question.type === "choice" ? "🅰 选择题" : "✍️ 开放问题"}：{question.question}
            </div>
            {question.type === "choice" && question.choices.length > 0 && (
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 8 }}>
                {question.choices.map((c) => (
                  <button
                    key={c}
                    className="btn sm"
                    style={answer === c ? { borderColor: "var(--accent)", background: "var(--accent-soft)", color: "var(--accent)" } : undefined}
                    onClick={() => { setAnswer(c); }}
                  >{c}</button>
                ))}
              </div>
            )}
            <textarea
              className="ed-input sticker-modal-text"
              rows={4}
              value={answer}
              onChange={(e) => setAnswer(e.target.value)}
              placeholder={question.type === "choice" ? "可直接选上面的选项，也可以在这里补充/修改你的说法…" : "说说你的想法（越具体越好）…"}
            />
            <div style={{ display: "flex", gap: 8, marginTop: 10, justifyContent: "space-between", alignItems: "center" }}>
              <span className="ed-stat" style={{ fontSize: 12 }}>第 {asked + 1} 问 · {turns.length > 0 ? `已回答 ${Math.floor(turns.length / 2)} 题` : "首问"}</span>
              <div style={{ display: "flex", gap: 8 }}>
                <button className="btn sm" onClick={onClose} disabled={busy}>取消</button>
                {asked === 0 && (
                  <button className="btn sm" disabled={busy} onClick={() => onDone(null)} title="不回答了，直接按当前信息生成（不满意可再点生成重来）">直接生成（跳过）</button>
                )}
                {asked > 0 && (
                  <button className="btn sm" disabled={busy} onClick={() => setFinished(true)}>不再追问，就这样生成</button>
                )}
                <button className="btn sm primary" disabled={busy || !answer.trim()} onClick={submitAnswer}>
                  {busy ? "思考中…" : turns.length >= 0 && asked + 1 >= 0 ? "回答并继续 →" : ""}
                </button>
              </div>
            </div>
          </div>
        ) : (
          <div className="empty"><span className="spinner" />AI 正在准备第一个问题…</div>
        )}
      </div>
    </div>
  );
}
