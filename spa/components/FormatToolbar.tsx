"use client";

import type { Editor } from "@tiptap/core";
import { removeEmptyParagraphs } from "../lib/cleanEmptyLines";
import { copyPlainTextToClipboard, editorPlainTextForTxt } from "../lib/editorClipboard";
import { normalizeChinesePunctuation } from "../lib/chinesePunctuation";

function ToolBtn({ onClick, active, label, title, disabled }: {
  onClick: () => void; active?: boolean; label: string; title?: string; disabled?: boolean;
}) {
  return (
    <button type="button" className={`ed-btn${active ? " active" : ""}`} disabled={disabled}
      onMouseDown={(e) => e.preventDefault()} onClick={onClick} title={title}>
      {label}
    </button>
  );
}

/** 正文格式工具栏：只用于修改模式；成章页与章设定页均只读显示正文。 */
export default function FormatToolbar({
  editor, disabled = false, readOnly = false, onNotice
}: {
  editor: Editor | null;
  disabled?: boolean;
  readOnly?: boolean;
  onNotice?: (message: string) => void;
}) {
  const chain = () => editor?.chain().focus();
  const off = disabled || readOnly || !editor;
  const copyOff = disabled || !editor;

  const stripEmptyLines = () => {
    if (off || !editor) return;
    const removed = removeEmptyParagraphs(editor);
    onNotice?.(removed > 0 ? `已去除 ${removed} 个空行（Ctrl+Z 可撤销）。` : "没有发现空行。");
    editor.commands.focus();
  };

  const copyTxt = async () => {
    if (!editor) return;
    const ok = await copyPlainTextToClipboard(editorPlainTextForTxt(editor));
    onNotice?.(ok
      ? "已复制无空行纯文本（适合粘贴到 txt）。Ctrl+C 复制保留段落空行，适合 Markdown。"
      : "复制失败：请检查浏览器剪贴板权限，或直接用 Ctrl+C。");
    editor.commands.focus();
  };

  const normalizePunctuation = () => {
    if (off || !editor) return;
    const count = normalizeChinesePunctuation(editor);
    onNotice?.(count > 0
      ? `标点已按中文习惯规范化（调整 ${count} 处，可 Ctrl+Z 撤销）。`
      : "没有发现需要规范化的标点。");
    editor.commands.focus();
  };

  return (
    <div className="chapter-editor-toolbar">
      <ToolBtn label="撤销" title="撤销" disabled={off} onClick={() => chain()?.undo().run()} />
      <ToolBtn label="重做" title="重做" disabled={off} onClick={() => chain()?.redo().run()} />
      <span className="ed-sep" />
      <ToolBtn label="B" title="粗体" disabled={off} active={editor?.isActive("bold")} onClick={() => chain()?.toggleBold().run()} />
      <ToolBtn label="I" title="斜体" disabled={off} active={editor?.isActive("italic")} onClick={() => chain()?.toggleItalic().run()} />
      <ToolBtn label="S" title="删除线" disabled={off} active={editor?.isActive("strike")} onClick={() => chain()?.toggleStrike().run()} />
      <span className="ed-sep" />
      <ToolBtn label="H1" title="一级标题" disabled={off} active={editor?.isActive("heading", { level: 1 })} onClick={() => chain()?.toggleHeading({ level: 1 }).run()} />
      <ToolBtn label="H2" title="二级标题" disabled={off} active={editor?.isActive("heading", { level: 2 })} onClick={() => chain()?.toggleHeading({ level: 2 }).run()} />
      <ToolBtn label="¶" title="正文段落" disabled={off} active={editor?.isActive("paragraph")} onClick={() => chain()?.setParagraph().run()} />
      <span className="ed-sep" />
      <ToolBtn label="• 列表" title="无序列表" disabled={off} active={editor?.isActive("bulletList")} onClick={() => chain()?.toggleBulletList().run()} />
      <ToolBtn label="1. 列表" title="有序列表" disabled={off} active={editor?.isActive("orderedList")} onClick={() => chain()?.toggleOrderedList().run()} />
      <ToolBtn label="“ ”" title="块引用" disabled={off} active={editor?.isActive("blockquote")} onClick={() => chain()?.toggleBlockquote().run()} />
      <ToolBtn label="—" title="分隔线" disabled={off} onClick={() => chain()?.setHorizontalRule().run()} />
      <span className="ed-sep" />
      <ToolBtn
        label="去空行"
        title="一键删除正文中的空行（空段落），可 Ctrl+Z 撤销"
        disabled={off}
        onClick={stripEmptyLines}
      />
      <ToolBtn
        label="标点规范化"
        title="全局按中文习惯调整标点：引号（含「」→“”）、半角标点、省略号、破折号、括号和标点两侧空格；可 Ctrl+Z 撤销"
        disabled={off}
        onClick={normalizePunctuation}
      />
      <ToolBtn
        label="复制txt"
        title="把当前选区（无选区则整章）复制为不含空行的纯文本，适合粘贴到 txt；Ctrl+C 复制保留段落空行，适合 Markdown"
        disabled={copyOff}
        onClick={() => void copyTxt()}
      />
    </div>
  );
}
