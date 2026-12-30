import type { ShotMapRangeView, StoryboardHighlightRole } from "../types";

/** 段落下标(0-based，只数非空 <p>) → main/secondary。 */
export function rolesByParagraph(ranges: ShotMapRangeView[]): Map<number, StoryboardHighlightRole> {
  const map = new Map<number, StoryboardHighlightRole>();
  for (const r of ranges) {
    if (!r.role) continue;
    for (let i = r.from; i <= r.to; i += 1) map.set(i, r.role);
  }
  return map;
}

function paragraphText(inner: string): string {
  return inner
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * 只给只读展示用：给正文顶层 <p> 加角色 class。
 * 不修改存储正文；正文编辑/导出仍使用原 HTML。
 * 段落计数与后端 splitParagraphs 一致（只数非空 <p>）。
 */
export function paintShotMapHtml(
  html: string,
  roles: Map<number, StoryboardHighlightRole>
): string {
  let index = 0;
  return html.replace(/<p(\s[^>]*)?>([\s\S]*?)<\/p>/gi, (whole, attrs = "", inner) => {
    if (!paragraphText(inner)) return whole;
    const role = roles.get(index);
    index += 1;
    if (!role) return whole;
    const extra = `hl-${role}`;
    const nextAttrs = /class\s*=\s*(["'])[^"']*\1/i.test(attrs)
      ? attrs.replace(/class\s*=\s*(["'])([^"']*)\1/i, (_m: string, q: string, cls: string) => `class=${q}${cls} ${extra}${q}`)
      : `${attrs} class="${extra}"`;
    return `<p${nextAttrs}>${inner}</p>`;
  });
}
