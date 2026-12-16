import type DOMPurifyType from "dompurify";

/*
 * Dashboard tile HTML comes from workflows and may carry third-party text, so it
 * is sanitized like document HTML: no scripts, handlers, stylesheets, frames
 * or forms. Inline style attributes stay so authors can lay things out; the
 * container uses `contain: paint`, so nothing can draw outside the tile.
 * External links open in a new tab; app paths stay in the app.
 */
const FORBID_TAGS = ["script", "style", "iframe", "object", "embed", "form", "input", "button", "select", "textarea", "link", "meta", "base", "video", "audio"];
const URI = /^(?:https:|mailto:|tel:|data:image\/(?:png|gif|jpeg|webp);|\/(?!\/)|#)/i;

export function sanitizeTileHtml(purifier: typeof DOMPurifyType, html: string): string {
  const clean = purifier.sanitize(html, { FORBID_TAGS, FORBID_ATTR: ["id", "name", "target"], ALLOWED_URI_REGEXP: URI, RETURN_TRUSTED_TYPE: false }) as string;
  const template = document.createElement("template");
  template.innerHTML = clean;
  template.content.querySelectorAll("a[href]").forEach((anchor) => {
    if (/^https:/i.test(anchor.getAttribute("href") ?? "")) {
      anchor.setAttribute("target", "_blank");
      anchor.setAttribute("rel", "noopener noreferrer");
    }
  });
  return template.innerHTML;
}
