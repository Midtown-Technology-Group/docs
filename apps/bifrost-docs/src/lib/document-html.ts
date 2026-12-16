import { restrictStyles } from "./document-styles";

/**
 * Presentation cleanup for imported (IT Glue / Word) document HTML.
 *
 * Imported bodies carry legacy <font> tags and inline typography that fight the
 * reader's typography and dark mode. This runs on already-sanitized markup and
 * only removes presentation; text, links, tables, images and structure stay.
 */
export type ReaderHeading = { id: string; level: number; text: string };

const DROP_STYLE = /^(font|font-family|font-size|font-weight|font-style|line-height|color|letter-spacing|word-spacing|text-indent|margin.*|padding.*|mso-.*|-webkit-.*|tab-stops|text-autospace|background(-color)?|white-space|orphans|widows|text-decoration-color)$/i;
const KEEP_BACKGROUND_TAGS = new Set(["TD", "TH", "TR", "MARK"]);
const URL_PATTERN = /\bhttps?:\/\/[^\s<>"'()]+[^\s<>"'().,;:!?]/gi;
const normalizeText = (value: string) => value.replace(/[ \s]+/g, " ").replace(/[×x]/g, "x").trim().toLowerCase();

function cleanStyle(element: HTMLElement) {
  const style = element.getAttribute("style");
  if (style === null) return;
  const kept = style.split(";").map(part => part.trim()).filter(Boolean).filter(part => {
    const property = part.slice(0, part.indexOf(":")).trim();
    if (!property) return false;
    if (/^background(-color)?$/i.test(property) && KEEP_BACKGROUND_TAGS.has(element.tagName)) {
      return !/:\s*(#fff(fff)?|white|transparent|rgb\(\s*255\s*,\s*255\s*,\s*255\s*\))\s*(!important)?\s*$/i.test(part);
    }
    // Text colors are an explicit editor feature, not imported typography.
    // Keep them only when the editor's data marker identifies the intent.
    if (/^color$/i.test(property) && element.tagName === "SPAN" && element.hasAttribute("data-text-color")) return true;
    return !DROP_STYLE.test(property);
  });
  if (kept.length) element.setAttribute("style", kept.join("; "));
  else element.removeAttribute("style");
}

function unwrap(element: Element) {
  const parent = element.parentNode;
  if (!parent) return;
  while (element.firstChild) parent.insertBefore(element.firstChild, element);
  parent.removeChild(element);
}

const MEDIA = "img,table,hr,iframe,video";
/** No text and no media, counting the element itself (a bare <img> is content). */
function isBlank(element: Element) {
  return !element.matches(MEDIA) && !element.querySelector(MEDIA) && !(element.textContent ?? "").replace(/[\u00a0\s]/g, "");
}

function autolink(root: ParentNode, doc: Document) {
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const targets: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node as Text;
    if (!URL_PATTERN.test(text.data)) continue;
    URL_PATTERN.lastIndex = 0;
    if (text.parentElement?.closest("a,code,pre,script,style,textarea")) continue;
    targets.push(text);
  }
  for (const text of targets) {
    const fragment = doc.createDocumentFragment();
    let last = 0;
    for (const match of text.data.matchAll(URL_PATTERN)) {
      const start = match.index ?? 0;
      if (start > last) fragment.append(text.data.slice(last, start));
      const link = doc.createElement("a");
      link.href = match[0];
      link.textContent = match[0];
      fragment.append(link);
      last = start + match[0].length;
    }
    if (last < text.data.length) fragment.append(text.data.slice(last));
    text.replaceWith(fragment);
  }
}

function slug(text: string) {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "section";
}

/** Clean `root` in place and return the headings it contains, with stable ids assigned. */
export function normalizeDocumentHtml(root: DocumentFragment | HTMLElement, title = "", authoredHtml = false): ReaderHeading[] {
  const doc = root.ownerDocument ?? document;
  root.querySelectorAll("font").forEach(unwrap);
  root.querySelectorAll("o\\:p").forEach(unwrap);
  if (authoredHtml) restrictStyles(root);
  else root.querySelectorAll<HTMLElement>("[style]").forEach(cleanStyle);
  root.querySelectorAll("[face],[size],[color]").forEach(element => { if (element.tagName !== "HR") { element.removeAttribute("face"); element.removeAttribute("size"); element.removeAttribute("color"); } });
  root.querySelectorAll("[bgcolor]").forEach(element => { if (/^(#fff(fff)?|white)$/i.test(element.getAttribute("bgcolor") ?? "")) element.removeAttribute("bgcolor"); });
  root.querySelectorAll("[class^='Mso'],[class*=' Mso']").forEach(element => element.removeAttribute("class"));
  root.querySelectorAll("span:not([class]):not([style]):not([id]):not([data-docs-record])").forEach(unwrap);

  // A body that opens by repeating the document title reads as a double title.
  const wanted = normalizeText(title);
  if (wanted) {
    for (const child of Array.from(root.children)) {
      if (isBlank(child)) { child.remove(); continue; }
      const text = normalizeText(child.textContent ?? "");
      if (text === wanted && !child.querySelector("img,table,a,video,iframe") && !child.id) child.remove();
      break;
    }
  }

  // Collapse runs of empty paragraphs left behind by Word exports.
  let previousBlank = true;
  for (const paragraph of Array.from(root.querySelectorAll("p, div"))) {
    if (paragraph.children.length && !paragraph.querySelector("br:only-child")) { previousBlank = false; continue; }
    const blank = isBlank(paragraph);
    if (blank && previousBlank) paragraph.remove();
    previousBlank = blank;
  }

  autolink(root, doc);
  root.querySelectorAll<HTMLAnchorElement>("a[href]").forEach(link => {
    if (/^https?:\/\//i.test(link.getAttribute("href") ?? "")) { link.target = "_blank"; link.rel = "noopener noreferrer"; }
  });

  const headings: ReaderHeading[] = [];
  const seen = new Map<string, number>();
  root.querySelectorAll<HTMLElement>("h1, h2, h3, h4").forEach((heading, index) => {
    const text = (heading.textContent ?? "").replace(/\s+/g, " ").trim();
    if (!text) return;
    // Keep authored anchors so imported in-document links still resolve.
    let id = heading.id;
    if (!id) {
      const base = `section-${slug(text)}`;
      const count = seen.get(base) ?? 0; seen.set(base, count + 1);
      id = count ? `${base}-${count + 1}` : base;
      heading.id = id;
    }
    headings.push({ id, level: Number(heading.tagName[1]) || index, text: text.slice(0, 140) });
  });
  return headings;
}
