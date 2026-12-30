import { Extension } from "@tiptap/core";
import type { Editor } from "@tiptap/core";
import { Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

const proofHighlightKey = new PluginKey<{ from: number; to: number } | null>("proofHighlight");

/** 检查面板点击问题时，在正文里临时高亮被定位的片段（装饰，不写入文档）。 */
export const ProofHighlightExtension = Extension.create({
  name: "proofHighlight",
  addProseMirrorPlugins() {
    return [
      new Plugin<{ from: number; to: number } | null>({
        key: proofHighlightKey,
        state: {
          init: () => null,
          apply(tr, value) {
            const meta = tr.getMeta(proofHighlightKey);
            if (meta !== undefined) return meta as { from: number; to: number } | null;
            return tr.docChanged ? null : value;
          }
        },
        props: {
          decorations(state) {
            const range = proofHighlightKey.getState(state);
            if (!range) return null;
            const { from, to } = range;
            if (from < 0 || to > state.doc.content.size || from >= to) return null;
            return DecorationSet.create(state.doc, [
              Decoration.inline(from, to, { class: "proof-jump-highlight" })
            ]);
          }
        }
      })
    ];
  }
});

/** 选中并滚动到正文里的问题片段；返回是否成功。 */
export function jumpToProofRange(editor: Editor, from: number, to: number): boolean {
  const size = editor.state.doc.content.size;
  if (from < 0 || to > size || from >= to) return false;
  try {
    const tr = editor.state.tr
      .setSelection(TextSelection.create(editor.state.doc, from, to))
      .setMeta(proofHighlightKey, { from, to });
    editor.view.dispatch(tr);
    try {
      const dom = editor.view.domAtPos(from);
      const node = dom.node.nodeType === 1 ? (dom.node as HTMLElement) : dom.node.parentElement;
      node?.scrollIntoView({ block: "center", behavior: "smooth" });
    } catch {
      /* 个别环境没有 scrollIntoView；选区和高亮已经生效 */
    }
    return true;
  } catch {
    return false;
  }
}

export function clearProofHighlight(editor: Editor | null): void {
  if (!editor || editor.isDestroyed) return;
  try {
    editor.view.dispatch(editor.state.tr.setMeta(proofHighlightKey, null));
  } catch {
    /* 编辑器已卸载时忽略 */
  }
}
