const color = /^(?:#[\da-f]{3,8}|[a-z]+|rgba?\([\d.,% /]+\))$/i;
const length = /^(?:0|(?:\d|[1-5]\d|6[0-4])px)$/;
const properties: ReadonlyArray<readonly [string, RegExp]> = [
  ["color", color],
  ["background-color", color],
  ["padding-top", length], ["padding-right", length], ["padding-bottom", length], ["padding-left", length],
  ["border-radius", /^(?:0|(?:\d|[1-5]\d|6[0-4])px)(?: (?:0|(?:\d|[1-5]\d|6[0-4])px)){0,3}$/],
];

export function restrictStyles(fragment: DocumentFragment | HTMLElement) {
  for (const element of fragment.querySelectorAll<HTMLElement>("[style]")) {
    const approved = document.createElement("span").style;
    for (const [property, allowed] of properties) {
      const value = element.style.getPropertyValue(property);
      if (allowed.test(value)) approved.setProperty(property, value);
    }
    if (approved.length) element.setAttribute("style", approved.cssText);
    else element.removeAttribute("style");
  }
}

export function hasAuthoredTextColor(element: HTMLElement) {
  return element.tagName === "SPAN" && element.hasAttribute("data-text-color");
}

export function normalizeLegacyEditorColors(html: string) {
  if (!/\bcolor\s*:/i.test(html)) return html;
  const template = document.createElement("template");
  template.innerHTML = html;
  let changed = false;
  for (const element of template.content.querySelectorAll<HTMLElement>("[style]")) {
    if (hasAuthoredTextColor(element) || !element.style?.removeProperty("color")) continue;
    if (!element.style.length) element.removeAttribute("style");
    changed = true;
  }
  return changed ? template.innerHTML : html;
}
