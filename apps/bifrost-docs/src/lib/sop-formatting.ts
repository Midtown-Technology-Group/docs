import { Node, type Attributes } from "@tiptap/core";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { Highlight } from "@tiptap/extension-highlight";
import { Color, TextStyle } from "@tiptap/extension-text-style";

const Callout = Node.create({
  name: "callout",
  group: "block",
  content: "block+",
  defining: true,
  parseHTML: () => [{ tag: "aside[data-callout]" }],
  renderHTML: () => ["aside", { "data-callout": "note" }, 0],
});

// Distinguish intentional formatting from legacy typography stripped by the reader.
const ColoredText = TextStyle.extend({
  renderHTML({ mark, HTMLAttributes }) {
    return ["span", { ...HTMLAttributes, "data-text-color": mark.attrs.color }, 0];
  },
});
const WordHighlight = Highlight.extend({
  parseHTML() {
    return [
      ...(this.parent?.() ?? []),
      { style: "background-color", getAttrs: color => color === "transparent" ? false : { color } },
    ];
  },
}).configure({ multicolor: true });

// Word processors and Markdown renderers often export plain checkbox lists.
function checkbox(item: HTMLElement) {
  return item.querySelector<HTMLInputElement>(':scope > input[type="checkbox"], :scope > p > input[type="checkbox"], :scope > label > input[type="checkbox"]');
}
function isChecklist(list: HTMLElement) {
  const items = Array.from(list.children) as HTMLElement[];
  return items.length > 0 && items.every(item => item.tagName === "LI" && checkbox(item));
}
const Checklist = TaskList.extend({
  parseHTML() {
    return [...(this.parent?.() ?? []), {
      tag: "ul", priority: 51, getAttrs: element => isChecklist(element) ? {} : false,
    }];
  },
});
const ChecklistItem = TaskItem.extend({
  addAttributes() {
    const attrs: Attributes = this.parent?.() ?? {};
    return {
      ...attrs,
      checked: {
        ...attrs.checked,
        parseHTML: (element: HTMLElement) => element.hasAttribute("data-checked")
          ? ["", "true"].includes(element.dataset.checked ?? "")
          : Boolean(checkbox(element)?.checked),
      },
    };
  },
  parseHTML() {
    return [...(this.parent?.() ?? []), {
      tag: "li", priority: 51, context: "taskList/",
    }];
  },
}).configure({ nested: true });

export const sopFormatting = [
  Callout, ColoredText, Color, WordHighlight, Checklist, ChecklistItem,
];
