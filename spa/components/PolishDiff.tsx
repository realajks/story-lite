"use client";

import type { PolishDiffResult } from "../lib/polishDiff";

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
