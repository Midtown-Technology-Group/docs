export type NavigationSection = { id: string; name: string; items: string[] };
export type DocsNavigation = {
  sections: NavigationSection[];
  unsectioned: string[];
  can_edit: boolean;
  /** New asset types join this section while it exists. An empty value leaves them unsectioned. */
  default_section_id?: string;
};

export const NAVIGATION_WORKFLOW = "functions/navigation.py::docs_navigation";
export const SAVE_NAVIGATION_WORKFLOW = "functions/navigation.py::docs_save_navigation";
export const NAVIGATION_UPDATED_EVENT = "bifrost-docs:navigation-updated";

/** Used only until the first navigation response is available (and by older installs). */
export function initialNavigation(): DocsNavigation {
  return {
    sections: [
      { id: "core", name: "Core", items: ["passwords", "locations", "documents", "domains", "ssl-certificates", "racks"] },
      { id: "custom-assets", name: "Custom Assets", items: [] },
    ],
    unsectioned: [],
    can_edit: false,
    default_section_id: "custom-assets",
  };
}

const uniqueKnown = (items: string[]) => [...new Set(items.filter((item) => typeof item === "string" && item.trim()))];

function cleanSection(value: unknown): NavigationSection | null {
  if (!value || typeof value !== "object") return null;
  const section = value as Partial<NavigationSection>;
  const id = typeof section.id === "string" ? section.id.trim() : "";
  const name = typeof section.name === "string" ? section.name.trim() : "";
  return id && name ? { id, name, items: Array.isArray(section.items) ? uniqueKnown(section.items) : [] } : null;
}

/** Normalize a workflow response before it reaches the controls or sidebar. */
export function normalizeNavigation(value: unknown): DocsNavigation {
  const response = value && typeof value === "object" ? value as Partial<DocsNavigation> : {};
  if (!("sections" in response) || !("unsectioned" in response)) return initialNavigation();
  const ids = new Set<string>();
  const sections = (Array.isArray(response.sections) ? response.sections : []).flatMap((section) => {
    const clean = cleanSection(section);
    if (!clean || ids.has(clean.id)) return [];
    ids.add(clean.id);
    return [clean];
  });
  return {
    sections,
    unsectioned: Array.isArray(response.unsectioned) ? uniqueKnown(response.unsectioned) : [],
    can_edit: response.can_edit === true,
    default_section_id: typeof response.default_section_id === "string" ? response.default_section_id : "",
  };
}

/**
 * Keeps server-defined layout stable while revealing every currently available item.
 * The default section is intentionally honored only while it still exists.
 */
export function reconcileNavigation(value: unknown, availableItems: string[]): DocsNavigation {
  const navigation = normalizeNavigation(value);
  const available = uniqueKnown(availableItems);
  const availableSet = new Set(available);
  const seen = new Set<string>();
  const sections = navigation.sections.map((section) => ({
    ...section,
    items: section.items.filter((item) => availableSet.has(item) && !seen.has(item) && (seen.add(item), true)),
  }));
  const unsectioned = navigation.unsectioned.filter((item) => availableSet.has(item) && !seen.has(item) && (seen.add(item), true));
  const defaultSection = sections.find((section) => section.id === navigation.default_section_id);
  for (const item of available) {
    if (seen.has(item)) continue;
    if (defaultSection && item.startsWith("asset:")) defaultSection.items.push(item);
    else unsectioned.push(item);
    seen.add(item);
  }
  return { ...navigation, sections, unsectioned };
}

export function moveNavigationItem(navigation: DocsNavigation, item: string, destinationId: string | null, destinationIndex?: number): DocsNavigation {
  const sections = navigation.sections.map((section) => ({ ...section, items: section.items.filter((key) => key !== item) }));
  const unsectioned = navigation.unsectioned.filter((key) => key !== item);
  const target = destinationId ? sections.find((section) => section.id === destinationId)?.items : unsectioned;
  if (!target) return navigation;
  target.splice(Math.max(0, Math.min(destinationIndex ?? target.length, target.length)), 0, item);
  return { ...navigation, sections, unsectioned };
}

export function removeNavigationSection(navigation: DocsNavigation, sectionId: string): DocsNavigation {
  const deleted = navigation.sections.find((section) => section.id === sectionId);
  if (!deleted) return navigation;
  return {
    ...navigation,
    sections: navigation.sections.filter((section) => section.id !== sectionId),
    unsectioned: [...navigation.unsectioned.filter((item) => !deleted.items.includes(item)), ...deleted.items],
  };
}
