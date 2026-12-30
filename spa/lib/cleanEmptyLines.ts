import type { Editor } from "@tiptap/core";

/**
 * 一键删除正文中的空段落（空行）。只处理顶层 paragraph；含图片等其它节点的段落不动。
 * 如果整章全是空段落，保留第一个，避免文档变成零节点。
 * 一次事务完成，可 Ctrl+Z 撤销；返回删除的空行数量。
 */
export function removeEmptyParagraphs(editor: Editor): number {
  const { doc } = editor.state;
  const ranges: { from: number; to: number }[] = [];

  doc.forEach((node, offset) => {
    if (node.type.name !== "paragraph") return;
    let meaningful = false;
    node.forEach((child) => {
      if (child.type.name === "hardBreak") return;
      if (child.isText) {
        if ((child.text ?? "").replace(/[\s\u00a0\u200b\uFEFF]/g, "")) meaningful = true;
        return;
      }
      meaningful = true;
    });
    if (!meaningful) ranges.push({ from: offset, to: offset + node.nodeSize });
  });

  if (ranges.length === 0) return 0;
  if (ranges.length === doc.childCount) ranges.shift(); // 全是空段落：留一个
  if (ranges.length === 0) return 0;

  const tr = editor.state.tr;
  for (let i = ranges.length - 1; i >= 0; i--) {
    tr.delete(ranges[i].from, ranges[i].to);
  }
  editor.view.dispatch(tr);
  return ranges.length;
}
