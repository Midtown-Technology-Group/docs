import { useCallback, useEffect, useMemo, useRef, useState, type SetStateAction } from "react";

export function documentNavigationScope(organizationId: string, viewerId?: string | null) {
  return JSON.stringify([viewerId ?? null, organizationId]);
}

/** Per-person, per-organization storage key for the folders a person has opened. */
export function folderExpansionStorageKey(organizationId: string, viewerId?: string | null) {
  return `bifrost-docs-folder-expanded:${documentNavigationScope(organizationId, viewerId)}`;
}

function readExpanded(organizationId: string, viewerId?: string | null): Set<string> {
  if (!organizationId) return new Set();
  try {
    const raw = localStorage.getItem(folderExpansionStorageKey(organizationId, viewerId));
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string" && Boolean(id)) : []);
  } catch {
    return new Set(); // storage unavailable or corrupt: fall back to the collapsed default
  }
}

function writeExpanded(organizationId: string, viewerId: string | null | undefined, expanded: Set<string>) {
  if (!organizationId) return;
  try {
    localStorage.setItem(folderExpansionStorageKey(organizationId, viewerId), JSON.stringify([...expanded]));
  } catch { /* optional preference */ }
}

type NavigationChoices = { scope: string; filter: string; expanded: Set<string>; revealedSelection: string };
const initialChoices = (scope: string, organizationId: string, viewerId?: string | null): NavigationChoices => ({ scope, filter: "", expanded: readExpanded(organizationId, viewerId), revealedSelection: "" });

/**
 * Keep navigation choices above temporary drawers, isolated to the current caller and organization.
 * Folders start collapsed; each person's expand/collapse choices persist across visits.
 */
export function useDocumentNavigationState(organizationId: string, viewerId?: string | null) {
  const scope = documentNavigationScope(organizationId, viewerId);
  const currentScope = useRef(scope);
  currentScope.current = scope;
  const defaults = useMemo(() => initialChoices(scope, organizationId, viewerId), [scope, organizationId, viewerId]);
  const [stored, setStored] = useState(() => initialChoices(scope, organizationId, viewerId));
  const choices = stored.scope === scope ? stored : defaults;
  useEffect(() => { setStored(previous => previous.scope === scope ? previous : initialChoices(scope, organizationId, viewerId)); }, [scope, organizationId, viewerId]);
  const persisted = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (stored.scope !== scope || persisted.current === stored.expanded) return;
    persisted.current = stored.expanded;
    writeExpanded(organizationId, viewerId, stored.expanded);
  }, [stored, scope, organizationId, viewerId]);
  const update = useCallback((change: (previous: NavigationChoices) => NavigationChoices) => {
    setStored(previous => {
      if (currentScope.current !== scope) return previous;
      return change(previous.scope === scope ? previous : initialChoices(scope, organizationId, viewerId));
    });
  }, [scope, organizationId, viewerId]);
  const setFilter = useCallback((value: SetStateAction<string>) => update(previous => ({ ...previous, filter: typeof value === "function" ? value(previous.filter) : value })), [update]);
  const setExpanded = useCallback((value: SetStateAction<Set<string>>) => update(previous => ({ ...previous, expanded: typeof value === "function" ? value(previous.expanded) : value })), [update]);
  const revealSelection = useCallback((selection: string, ancestors: Set<string>) => update(previous => {
    if (previous.revealedSelection === selection) return previous;
    const missing = [...ancestors].filter(id => !previous.expanded.has(id));
    return { ...previous, revealedSelection: selection, expanded: missing.length ? new Set([...previous.expanded, ...missing]) : previous.expanded };
  }), [update]);
  return { filter: choices.filter, setFilter, expanded: choices.expanded, setExpanded, revealSelection };
}

export type DocumentNavigationState = ReturnType<typeof useDocumentNavigationState>;
