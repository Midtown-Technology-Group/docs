import { Extension, Node, type Editor } from "@tiptap/core";
import { DOMParser as ProseMirrorParser, DOMSerializer } from "@tiptap/pm/model";
import DOMPurify from "dompurify";

import { restrictStyles } from "./document-styles";

function sanitize(html: string): DocumentFragment | null {
  try {
    return DOMPurify.sanitize(html, {
      USE_PROFILES: { html: true },
      FORBID_TAGS: ["base", "form", "iframe", "link", "meta", "style"],
      ALLOWED_URI_REGEXP: /^(?:(?:(?:f|ht)tps?|mailto|tel|bifrost-attachment|bifrost-pending):|[^a-z]|[a-z+.-]+(?:[^a-z+.\-:]|$))/i,
      RETURN_DOM_FRAGMENT: true,
    });
  } catch {
    return null;
  }
}

export function createAuthoredHtml() {
  const styles = new WeakMap<HTMLElement, string>();
  const inlineStyle = {
    default: null,
    parseHTML: (element: HTMLElement) => styles.get(element) ?? null,
    renderHTML: ({ authoredStyle }: { authoredStyle?: string }) =>
      authoredStyle ? { style: authoredStyle } : {},
  };
  const stylesExtension = Extension.create({
    name: "authoredStyles",
    addGlobalAttributes() {
      return [{
        types: ["paragraph", "heading", "tableCell", "tableHeader", "codeBlock", "textStyle"],
        attributes: { authoredStyle: inlineStyle },
      }];
    },
  });
  const styledBlock = Node.create({
    name: "styledBlock",
    group: "block",
    content: "block+",
    addAttributes: () => ({ authoredStyle: inlineStyle }),
    parseHTML: () => [{ tag: "div", getAttrs: element => styles.has(element as HTMLElement) ? null : false }],
    renderHTML: ({ HTMLAttributes }) => ["div", HTMLAttributes, 0],
  });
  function parse(editor: Editor, html: string, imageSource?: (reference: string) => string) {
    const content = sanitize(html);
    if (!content) return null;
    restrictStyles(content);
    if (imageSource) {
      for (const image of content.querySelectorAll("img[src]")) {
        image.setAttribute("src", imageSource(image.getAttribute("src")!));
      }
    }
    for (const element of content.querySelectorAll<HTMLElement>("div[style],p[style],h1[style],h2[style],h3[style],h4[style],td[style],th[style],pre[style],span[style]")) {
      const textColor = element.tagName === "SPAN" ? element.style.color : "";
      if (textColor) element.style.removeProperty("color");
      if (element.style.cssText) styles.set(element, element.style.cssText);
      // The metadata stays scoped to this parse. Existing Word style rules see only actual clipboard styles.
      if (element.tagName !== "SPAN") element.removeAttribute("style");
      else element.style.cssText = textColor ? `color: ${textColor}` : "";
      if (element.tagName === "SPAN" && !element.getAttribute("style")?.trim()) element.setAttribute("style", "padding: 0");
    }
    return ProseMirrorParser.fromSchema(editor.schema).parse(content);
  }

  function preview(editor: Editor, html: string) {
    const parsed = parse(editor, html);
    if (!parsed) return null;
    const template = document.createElement("template");
    template.content.append(DOMSerializer.fromSchema(editor.schema).serializeFragment(parsed.content));
    const sanitized = sanitize(template.innerHTML);
    if (!sanitized) return null;
    const safe = document.createElement("template");
    safe.content.append(sanitized);
    restrictStyles(safe.content);
    return safe.innerHTML;
  }

  return { extensions: [stylesExtension, styledBlock], parse, preview };
}
