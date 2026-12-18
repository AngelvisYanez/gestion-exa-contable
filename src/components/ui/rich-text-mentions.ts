import { Node, type Editor } from "@tiptap/react";

export type MentionOption = { id: number; nombre: string };

export const Mencion = Node.create({
  name: "mencion",
  group: "inline",
  inline: true,
  atom: true,
  addAttributes() {
    return {
      id: {
        default: null,
        parseHTML: (element: HTMLElement) => Number(element.dataset.mencionUsuario),
      },
      nombre: {
        default: "",
        parseHTML: (element: HTMLElement) => (element.textContent || "").replace(/^@/, ""),
      },
    };
  },
  parseHTML() {
    return [{ tag: "span[data-mencion-usuario]" }];
  },
  renderHTML({ node }) {
    return ["span", { "data-mencion-usuario": node.attrs.id }, `@${node.attrs.nombre}`];
  },
  renderText({ node }) {
    return `@${node.attrs.nombre}`;
  },
});

export function readMention(editor: Editor) {
  const { selection } = editor.state;
  const { $from } = selection;
  if (!selection.empty || !$from.parent.isTextblock || editor.isActive("codeBlock") || editor.isActive("code")) return null;
  const before = $from.parent.textBetween(0, $from.parentOffset, "", "\uFFFC");
  const match = /(?:^|[\s(])@([\p{L}\p{M}\p{N} ._'-]{0,80})$/u.exec(before);
  if (!match) return null;
  return { from: $from.pos - match[1].length - 1, to: $from.pos, query: match[1] };
}

export function filterMentions(options: MentionOption[], query: string) {
  const normalize = (value: string) => value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  const words = normalize(query).trim().split(/\s+/);
  return options.filter(({ nombre }) => {
    const name = normalize(nombre);
    return words.every((word) => name.includes(word));
  }).slice(0, 8);
}
