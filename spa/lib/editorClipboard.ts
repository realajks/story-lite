import type { Editor } from "@tiptap/core";

/**
 * 复制为纯文本（txt）时去掉空行，只保留有内容的行，段落/换行统一成单个换行。
 * 浏览器从 contenteditable 复制时，块级段落之间会被转成空行；写 Markdown 又需要这些空行，
 * 所以默认 Ctrl+C 保留空行，另提供「复制txt」按钮使用本函数。
 */
export function plainTextForClipboard(raw: string): string {
  return raw
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .join("\n");
}

/** 当前选区（无选区则整章）的纯文本，去空行。 */
export function editorPlainTextForTxt(editor: Editor): string {
  const { from, to, empty } = editor.state.selection;
  const start = empty ? 0 : from;
  const end = empty ? editor.state.doc.content.size : to;
  return plainTextForClipboard(editor.state.doc.textBetween(start, end, "\n", "\n"));
}

/**
 * 把纯文本写入剪贴板。
 * 局域网 HTTP 访问时 navigator.clipboard 不可用（需要安全上下文），退回到隐藏 textarea + execCommand。
 */
export async function copyPlainTextToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch { /* 回落 execCommand */ }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.left = "-9999px";
    ta.style.top = "0";
    document.body.appendChild(ta);
    ta.select();
    ta.setSelectionRange(0, text.length);
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}
