"use client";

import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";

/**
 * 复核修订稿的可编辑区：完整正文（含没有检测出问题的段落）都能直接改；
 * StarterKit 自带撤销/重做历史，Ctrl+Z 可撤回。父组件通过 key 在换修订稿时重建实例。
 */
export default function RevisionEditArea({
  initialHtml,
  onChange
}: {
  initialHtml: string;
  onChange: (html: string) => void;
}) {
  const editor = useEditor({
    extensions: [StarterKit],
    content: initialHtml,
    editorProps: {
      attributes: {
        class: "chapter-editor-prose",
        style: "min-height: 320px; max-height: 50vh;"
      }
    },
    onUpdate: ({ editor }) => onChange(editor.getHTML())
  });

  return (
    <div style={{ marginTop: 8 }}>
      <div style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 6, flexWrap: "wrap" }}>
        <button
          type="button"
          className="btn sm"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => editor?.chain().focus().undo().run()}
          title="撤销（Ctrl+Z）"
        >
          ↶ 撤销
        </button>
        <button
          type="button"
          className="btn sm"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => editor?.chain().focus().redo().run()}
          title="重做（Ctrl+Shift+Z / Ctrl+Y）"
        >
          ↷ 重做
        </button>
        <span className="ed-stat">可直接编辑任意内容；Ctrl+Z 撤回上一步</span>
      </div>
      <div style={{ border: "1px solid var(--border)", borderRadius: 6, overflow: "hidden" }}>
        {editor ? (
          <EditorContent editor={editor} />
        ) : (
          <div className="ed-stat" style={{ padding: 12 }}>编辑器载入中…</div>
        )}
      </div>
    </div>
  );
}
