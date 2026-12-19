"use client";

import type { PolishDiffResult, SelectableDiffResult } from "../lib/polishDiff";

/**
 * 润色单栏对照：以原文为底，红色删除线 = 被改掉的原文，绿色底纹 = 润色后的新写法。
 * 只展示差异，不提供编辑；「应用润色」仍由父组件把完整 polished 写回编辑器。
 */
export default function PolishDiff({ result }: { result: PolishDiffResult }) {
  const { blocks, changedBlocks, deletedChars, insertedChars } = result;

  return (
    <div className="pd-wrap">
      <div className="pd-legend">
        <span className="pd-legend-item"><i className="pd-swatch pd-swatch-same" />原文保留</span>
        <span className="pd-legend-item"><del className="pd-del">删除线</del>被改掉的原文</span>
        <span className="pd-legend-item"><ins className="pd-ins">绿底</ins>润色后的写法</span>
        <span className="pd-legend-stat">
          {changedBlocks === 0
            ? "本次未改动正文"
            : `${changedBlocks} 段有改动 · 删 ${deletedChars} 字 / 增 ${insertedChars} 字`}
        </span>
      </div>

      <div className="pd-diff">
        {blocks.map((b, bi) => (
          <p key={bi} className={`pd-block pd-block-${b.kind}`}>
            {b.spans.map((s, si) => {
              if (s.type === "del") {
                return <del key={si} className="pd-del" title="被改掉的原文">{s.text}</del>;
              }
              if (s.type === "ins") {
                return <ins key={si} className="pd-ins" title="润色后的新写法">{s.text}</ins>;
              }
              return <span key={si}>{s.text}</span>;
            })}
          </p>
        ))}
        {blocks.length === 0 && <p className="pd-empty">正文为空，无法对照。</p>}
      </div>
    </div>
  );
}

/**
 * 可逐块选择时使用的对照列表：
 * - 未改动段落只展示；
 * - 改动块（修改/删除/新增）带“接受/放弃”勾选（由父组件传 accepted / onToggle）。
 *   默认全部接受；取消勾选则保留原文。
 */
export function SelectableDiff({
  result,
  accepted,
  onToggle,
  disabled = false
}: {
  result: SelectableDiffResult;
  accepted: Record<string, boolean>;
  onToggle: (id: string, next: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <div className="pd-wrap">
      <div className="pd-legend">
        <span className="pd-legend-item"><i className="pd-swatch pd-swatch-same" />原文保留</span>
        <span className="pd-legend-item"><del className="pd-del">删除线</del>被改掉的原文</span>
        <span className="pd-legend-item"><ins className="pd-ins">绿底</ins>润色后的写法</span>
        <span className="pd-legend-stat">
          {result.changedBlocks === 0
            ? "本次未改动正文"
            : `${result.changedBlocks} 段有改动 · 删 ${result.deletedChars} 字 / 增 ${result.insertedChars} 字`}
        </span>
      </div>

      <div className="pd-diff">
        {result.blocks.map((b) => {
          if (b.kind === "same") {
            return (
              <p key={b.id} className="pd-block pd-block-same">
                <span>{b.text}</span>
              </p>
            );
          }
          const isAccepted = accepted[b.id] !== false;
          const label = b.kind === "del" ? "删除此段" : b.kind === "ins" ? "新增此段" : "采用改写";
          const tag = b.kind === "del" ? "删除" : b.kind === "ins" ? "新增" : "修改";
          return (
            <div
              key={b.id}
              className={`pd-block pd-block-${b.kind}`}
              style={{ display: "flex", gap: 8, alignItems: "flex-start", marginBottom: "0.6em" }}
            >
              <label
                title={`${isAccepted ? "取消勾选将保留原文；" : "勾选后将"}${label}`}
                style={{ flex: "0 0 auto", display: "inline-flex", alignItems: "center", gap: 4, fontSize: 11, color: "var(--text-faint)", userSelect: "none", paddingTop: 2 }}
              >
                <input
                  type="checkbox"
                  aria-label={isAccepted ? `放弃该处修改：${tag}` : `采用该处修改：${tag}`}
                  checked={isAccepted}
                  disabled={disabled}
                  onChange={(e) => onToggle(b.id, e.target.checked)}
                />
                <span>{isAccepted ? "采用" : "保留原文"}</span>
              </label>
              <div style={{ flex: 1, minWidth: 0 }}>
                <span className="ed-stat" style={{ fontSize: 11, marginRight: 4 }}>[{tag}]</span>
                {b.spans.map((s, si) => {
                  if (s.type === "del") {
                    return <del key={si} className="pd-del" title="被改掉的原文">{s.text}</del>;
                  }
                  if (s.type === "ins") {
                    return <ins key={si} className="pd-ins" title="润色后的新写法">{s.text}</ins>;
                  }
                  return <span key={si}>{s.text}</span>;
                })}
              </div>
            </div>
          );
        })}
        {result.blocks.length === 0 && <p className="pd-empty">正文为空，无法对照。</p>}
      </div>
    </div>
  );
}
