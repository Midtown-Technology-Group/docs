import { useEffect, useMemo, useState } from "react";
import { ChevronRight, Clock3, Lock, Star } from "lucide-react";
import { readRecentRecords, RECENT_RECORDS_EVENT } from "../layout/recentRecords";
import { documentNavigationScope } from "../useDocumentNavigationState";
import type { IndexedDocument } from "./documentIndex";

function storedIds(key: string) {
  try {
    const ids: unknown = key && JSON.parse(localStorage.getItem(key) ?? "[]");
    return new Set<string>(Array.isArray(ids) ? ids.filter(id => typeof id === "string") : []);
  } catch { return new Set<string>(); }
}

export function useDocumentShortcuts(viewerId: string | null, organizationId: string, documents: IndexedDocument[], current: string | null) {
  const key = viewerId && organizationId ? "bifrost-docs-favorites:" + documentNavigationScope(organizationId, viewerId) : "";
  const [revision, refresh] = useState(0);
  const [saved, setSaved] = useState<{ key: string; ids: Set<string> }>();
  useEffect(() => {
    const recent = () => refresh(n => n + 1);
    const sync = (event: StorageEvent) => {
      if (!event.key || event.key === key) setSaved(undefined);
      recent();
    };
    window.addEventListener(RECENT_RECORDS_EVENT, recent);
    window.addEventListener("storage", sync);
    recent();
    return () => {
      window.removeEventListener(RECENT_RECORDS_EVENT, recent);
      window.removeEventListener("storage", sync);
    };
  }, [key]);

  // Use cached IDs for ordering only. Resolve names and restrictions from the live index.
  const ids = useMemo(() => saved?.key === key ? saved.ids : storedIds(key), [saved, key, revision]);
  const pages = useMemo(() => new Map(documents.map(doc => [doc.id, doc])), [documents]);
  const resolve = (id: string) => pages.get(id) ?? [];
  const favorites = [...ids].flatMap(resolve);
  const recent = useMemo(() => key ? readRecentRecords(viewerId)
    .filter(row => row.kind === "documents" && row.organizationId === organizationId && row.id !== current && !ids.has(row.id))
    .flatMap(row => pages.get(row.id) ?? []).slice(0, 5) : [], [viewerId, key, organizationId, current, pages, ids, revision]);
  function toggle(id: string) {
    if (!key || !pages.has(id)) return;
    const next = new Set(ids);
    if (next.has(id)) next.delete(id); else next.add(id);
    setSaved({ key, ids: next });
    try { localStorage.setItem(key, JSON.stringify([...next])); } catch { /* Keep the in-memory preference. */ }
  }
  return { favorites, recent, ids, toggle, enabled: Boolean(key) };
}

export function DocumentShortcuts({ shortcuts, onOpen }: {
  shortcuts: ReturnType<typeof useDocumentShortcuts>; onOpen: (page: IndexedDocument) => void;
}) {
  const { favorites, recent, toggle } = shortcuts;
  function list(pages: IndexedDocument[], pinned: boolean) {
    return pages.map(page => <div className="wiki-tree__row" key={page.id}>
      {pinned && <button type="button" className="wiki-tree__star" aria-label={`Remove ${page.name} from favorites`} onClick={() => toggle(page.id)}>
        <Star size={15} fill="currentColor" aria-hidden="true" />
      </button>}
      <button type="button" className="wiki-tree__link" onClick={() => onOpen(page)}>
        {!pinned && <Clock3 className="wiki-tree__icon" aria-hidden="true" />}
        <span className="wiki-tree__label" title={page.name}>{page.name}</span>
        {page.status === "draft" && <span className="wiki-tree__tag">Draft</span>}
        {page.restricted && <Lock className="wiki-tree__lock" aria-label="Restricted" />}
      </button>
    </div>);
  }
  return <>
    {favorites.length > 0 && <section className="wiki-tree__shortcuts" aria-label="Favorites">
      <h3>Favorites</h3>{list(favorites, true)}
    </section>}
    {recent.length > 0 && <details className="wiki-tree__shortcuts">
      <summary>Recently viewed<ChevronRight size={14} aria-hidden="true" /></summary>
      {list(recent, false)}
    </details>}
    <h3>Browse</h3>
  </>;
}
