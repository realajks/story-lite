import type { Editor } from "@tiptap/core";
import { history } from "@tiptap/pm/history";
import { EditorState } from "@tiptap/pm/state";

/**
 * 清空当前编辑器的撤销/重做历史，同时保留当前正文、选区和滚动位置。
 * ProseMirror 没有公开的 clearHistory()：用一个新的 history 插件实例重建状态；
 * 必须用 EditorState.create 而不是 state.reconfigure，否则会沿用旧的撤销栈。
 */
export function resetEditorHistory(editor: Editor): void {
  const state = editor.state;
  const replacement = history();
  const index = state.plugins.findIndex((plugin) => plugin.spec.key === replacement.spec.key);
  if (index < 0) return;
  const plugins = [...state.plugins];
  plugins[index] = replacement;
  const nextState = EditorState.create({
    doc: state.doc,
    plugins,
    schema: state.schema,
    selection: state.selection,
    storedMarks: state.storedMarks
  });
  editor.view.updateState(nextState);
}
