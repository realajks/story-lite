import { Extension } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

export type ShotMapRole = "main" | "secondary";

const shotMapKey = new PluginKey<Map<number, ShotMapRole>>("shotMapRoles");

/**
 * TipTap 只读装饰：按“非空段落”下标给段落节点加 hl-main / hl-secondary class。
 * 装饰只在编辑器视图层生效，不写进文档 HTML，不影响保存、导出和复制。
 */
export const ShotMapRolesExtension = Extension.create({
  name: "shotMapRoles",
  addCommands() {
    return {
      setShotMapRoles: (roles: Map<number, ShotMapRole>) => ({ tr, dispatch }: any) => {
        if (dispatch) dispatch(tr.setMeta(shotMapKey, roles));
        return true;
      }
    } as any;
  },
  addProseMirrorPlugins() {
    return [
      new Plugin<Map<number, ShotMapRole>>({
        key: shotMapKey,
        state: {
          init: () => new Map(),
          apply(tr, value) {
            const meta = tr.getMeta(shotMapKey) as Map<number, ShotMapRole> | undefined;
            return meta ?? value;
          }
        },
        props: {
          decorations(state) {
            const roles = shotMapKey.getState(state);
            if (!roles || roles.size === 0) return null;
            const decorations: Decoration[] = [];
            let index = 0;
            state.doc.forEach((node, offset) => {
              if (node.type.name !== "paragraph") return;
              if (!node.textContent.trim()) return;
              const role = roles.get(index);
              if (role) {
                decorations.push(Decoration.node(offset, offset + node.nodeSize, { class: `hl-${role}` }));
              }
              index += 1;
            });
            return DecorationSet.create(state.doc, decorations);
          }
        }
      })
    ];
  }
});
