import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { tables } from "@/lib/data";
import { useTableInvalidations } from "@/lib/table-realtime";

export type IndexedFolder = { id: string; name: string; parentId: string; icon?: string; sourceSystem?: string; restricted: boolean };
export type IndexedDocument = { id: string; name: string; folderId: string; sourceSystem?: string; status?: string; restricted: boolean; updatedAt?: string };
export type DocumentIndex = {
  organizationId: string;
  folders: IndexedFolder[];
  documents: IndexedDocument[];
  loading: boolean;
  error: string;
  loaded: boolean;
  reload: () => Promise<void>;
};

const text = (value: unknown) => typeof value === "string" ? value : "";
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);

export function normalizeIndex(response: unknown): { folders: IndexedFolder[]; documents: IndexedDocument[] } {
  const body = response && typeof response === "object" ? response as Record<string, unknown> : {};
  const folders = Array.isArray(body.folders) ? body.folders : [];
  const documents = Array.isArray(body.documents) ? body.documents : [];
  return {
    folders: folders.flatMap((item): IndexedFolder[] => {
      const row = item && typeof item === "object" ? item as Record<string, unknown> : {};
      const id = text(row.id);
      return id ? [{ id, name: text(row.name) || id, parentId: text(row.parent_id), icon: text(row.icon) || undefined, sourceSystem: text(row.source_system) || undefined, restricted: row.restricted === true }] : [];
    }),
    documents: documents.flatMap((item): IndexedDocument[] => {
      const row = item && typeof item === "object" ? item as Record<string, unknown> : {};
      const id = text(row.id);
      return id ? [{ id, name: text(row.name) || "Untitled document", folderId: text(row.folder_id), sourceSystem: text(row.source_system) || undefined, status: text(row.status) || undefined, restricted: row.restricted === true, updatedAt: text(row.updated_at) || undefined }] : [];
    }),
  };
}

const PAGE = 1000; // the table API's page cap
type Row = { id?: unknown; data?: Record<string, unknown> | null; updated_at?: unknown };

/** Every row of one table for the organization. Table policies decide visibility:
 *  organization scope, the documents type grant, and restricted rows for administrators only. */
async function readAll(table: string, where: Record<string, unknown>): Promise<{ rows: Row[]; tableId: string | null }> {
  const rows: Row[] = [];
  for (let offset = 0; ; offset += PAGE) {
    const result = await tables.query(table, { where, limit: PAGE, offset, order_by: "name", order_dir: "asc", skip_count: true });
    const page = Array.isArray(result?.documents) ? result.documents as Row[] : [];
    rows.push(...page);
    if (page.length < PAGE) return { rows, tableId: typeof result?.table_id === "string" ? result.table_id : null };
  }
}

/** Folder and document titles for one organization, read straight from the tables. */
export async function readDocumentIndex(organizationId: string): Promise<{ folders: IndexedFolder[]; documents: IndexedDocument[]; tableIds: string[] }> {
  const [folders, documents] = await Promise.all([
    readAll("docs-document-folders", { organization_id: organizationId }),
    readAll("docs-documents", { organization_id: organizationId, archived: { ne: true } }),
  ]);
  const flat = (row: Row): Record<string, unknown> => ({ ...(row.data ?? {}), id: row.id, updated_at: row.data?.source_updated_at ?? row.updated_at });
  const index = normalizeIndex({
    folders: folders.rows.map(flat),
    documents: documents.rows.map(flat).filter(row => row.organization_id === organizationId && row.archived !== true),
  });
  return { ...index, tableIds: [folders.tableId, documents.tableId].filter((id): id is string => Boolean(id)) };
}

// The last index for this viewer and organization, kept for the tab's lifetime so a
// reload shows the tree at once while a fresh copy loads. Cleared when access is lost.
const SNAPSHOT_KEY = "bifrost-docs-index:";
type IndexSnapshot = { folders: IndexedFolder[]; documents: IndexedDocument[] };
function readSnapshot(scope: string): IndexSnapshot | null {
  try { const raw = window.sessionStorage.getItem(SNAPSHOT_KEY + scope); return raw ? normalizeIndex(JSON.parse(raw)) : null; } catch { return null; }
}
function writeSnapshot(scope: string, index: IndexSnapshot) {
  try { window.sessionStorage.setItem(SNAPSHOT_KEY + scope, JSON.stringify(index)); } catch { /* optional speed-up */ }
}
function dropSnapshot(scope: string) {
  try { window.sessionStorage.removeItem(SNAPSHOT_KEY + scope); } catch { /* optional speed-up */ }
}

/** Load folder and document titles once per organization. */
export function useDocumentIndex(organizationId: string, viewerId?: string | null): DocumentIndex {
  const generation = useRef(0);
  const scope = JSON.stringify([viewerId ?? null, organizationId]);
  const [state, setState] = useState<{ scope: string; folders: IndexedFolder[]; documents: IndexedDocument[]; loading: boolean; error: string; loaded: boolean }>(() => {
    const snapshot = organizationId && viewerId ? readSnapshot(scope) : null;
    return snapshot ? { scope, ...snapshot, loading: true, error: "", loaded: true } : { scope, folders: [], documents: [], loading: Boolean(organizationId), error: "", loaded: false };
  });
  const [tables_, setTables] = useState<{ scope: string; ids: string[] }>({ scope: "", ids: [] });

  const load = useCallback(async () => {
    const current = ++generation.current;
    if (!organizationId) { setState({ scope, folders: [], documents: [], loading: false, error: "", loaded: false }); return; }
    setState(previous => {
      if (previous.scope === scope) return { ...previous, loading: true, error: "" };
      const snapshot = viewerId ? readSnapshot(scope) : null;
      return snapshot ? { scope, ...snapshot, loading: true, error: "", loaded: true } : { scope, folders: [], documents: [], loading: true, error: "", loaded: false };
    });
    try {
      const { tableIds, ...index } = await readDocumentIndex(organizationId);
      if (current !== generation.current) return;
      if (viewerId) writeSnapshot(scope, index);
      setState({ scope, ...index, loading: false, error: "", loaded: true });
      // The reads name the tables to watch, including after access was lost and regained.
      setTables(previous => previous.scope === scope && previous.ids.join() === tableIds.join() ? previous : { scope, ids: tableIds });
    } catch (failure) {
      if (current === generation.current) setState(previous => ({ ...previous, scope, loading: false, error: errorText(failure) }));
    }
  }, [organizationId, scope, viewerId]);

  useEffect(() => { void load(); return () => { generation.current += 1; }; }, [load]);

  // Subscriptions belong to one caller/organization scope; never reuse a previous scope's tables.
  const tableIds = tables_.scope === scope ? tables_.ids : [];
  useTableInvalidations(tableIds, organizationId || null, () => { void load(); }, () => {
    generation.current += 1; // a refresh already in flight must not repopulate the tree
    dropSnapshot(scope);
    setTables({ scope: "", ids: [] });
    setState({ scope, folders: [], documents: [], loading: false, error: "", loaded: false });
  });

  const current = state.scope === scope ? state : { folders: [], documents: [], loading: Boolean(organizationId), error: "", loaded: false };
  return useMemo(() => ({ organizationId, folders: current.folders, documents: current.documents, loading: current.loading, error: current.error, loaded: current.loaded, reload: load }), [organizationId, current.folders, current.documents, current.loading, current.error, current.loaded, load]);
}

const DocumentIndexContext = createContext<DocumentIndex | null>(null);
export function DocumentIndexProvider({ value, children }: { value: DocumentIndex; children: ReactNode }) {
  return <DocumentIndexContext.Provider value={value}>{children}</DocumentIndexContext.Provider>;
}
export function useDocumentIndexContext() { return useContext(DocumentIndexContext); }

/** Folder chain from the root to `folderId`, tolerant of cycles and missing parents. */
export function folderTrail(folders: IndexedFolder[], folderId: string | null | undefined): IndexedFolder[] {
  const byId = new Map(folders.map(folder => [folder.id, folder]));
  const trail: IndexedFolder[] = []; const seen = new Set<string>();
  let current = folderId ? byId.get(folderId) : undefined;
  while (current && !seen.has(current.id)) { seen.add(current.id); trail.unshift(current); current = current.parentId ? byId.get(current.parentId) : undefined; }
  return trail;
}
