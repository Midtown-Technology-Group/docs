import { catalogEntry } from "./catalog";

export const recordKinds = ["documents", "flexible-assets", "locations", "domains", "ssl-certificates", "passwords"] as const;
export const targetOptions = recordKinds.map(value => ({ value, label: catalogEntry(value).singular }));

export function parseReference(value: unknown) {
  if (typeof value !== "string") return null;
  const [type, id, ...extra] = value.split(":");
  const kind = recordKinds.find(item => item === type);
  return kind && /^[a-zA-Z0-9_-]{1,128}$/.test(id || "") && !extra.length ? { kind, id } : null;
}

export const recordSelector = "span[data-docs-record]";

export function documentReferences(html: string) {
  if (!html.toLowerCase().includes("data-docs-record")) return [];
  const template = document.createElement("template");
  template.innerHTML = html;
  const values = Array.from(template.content.querySelectorAll<HTMLElement>(recordSelector), el => el.dataset.docsRecord);
  return [...new Set(values)].filter((value): value is string => !!parseReference(value)).slice(0, 100);
}
