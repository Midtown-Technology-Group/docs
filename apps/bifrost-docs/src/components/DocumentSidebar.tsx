import { useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from "react";
import { Link, useLocation, useMatch, useNavigate } from "react-router-dom";
import { Check, ChevronRight, FilePlus2, FileText, Palette, FolderInput, Star, FolderPlus, BookOpen, Lock, Pencil, RefreshCw, Search, X } from "lucide-react";
import { tables, useWorkflowMutation } from "@/lib/data";
import { BfAlert } from "@/components/bifrost/BfAlert";
import { BfActionMenu } from "@/components/bifrost/BfActionMenu";
import { BfButton } from "@/components/bifrost/BfButton";
import { BfCombobox } from "@/components/bifrost/BfCombobox";
import { BfDialog } from "@/components/bifrost/BfDialog";
import { useDocsOrganizations } from "@/components/layout/useDocsOrganizations";
import { documentMutationRefs } from "@/lib/editing";
import { cn } from "@/lib/ds-utils";
import { useDocumentIndexContext, type IndexedDocument } from "./wiki/documentIndex";
import { useDocumentNavigationState, type DocumentNavigationState } from "./useDocumentNavigationState";
import { DocumentShortcuts, useDocumentShortcuts } from "./wiki/DocumentShortcuts";
import { FolderIcon, FolderIconPicker, suggestedFolderIcon } from "./wiki/FolderIcon";
import "./DocumentSidebar.css";

export type FolderRow = { id: string; name: string; parentId: string; icon?: string; sourceSystem?: string; restricted?: boolean };
export type FolderNode = FolderRow & { children: FolderNode[] };
type DocumentRow = IndexedDocument;
type DraggedItem = { kind: "folder" | "document"; id: string };
type MoveTarget = { kind: "folder"; node: FolderRow } | { kind: "document"; document: DocumentRow };
const DRAG_TYPE = "application/x-bifrost-docs-sidebar";
const INDENT = 14;
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);

export function buildFolderTree(rows: FolderRow[]): FolderNode[] {
  const nodes = new Map(rows.map((row) => [row.id, { ...row, children: [] as FolderNode[] }]));
  const roots: FolderNode[] = [];
  for (const node of nodes.values()) {
    const ancestors = new Set<string>([node.id]); let current = node.parentId; let broken = false;
    while (current) { if (ancestors.has(current)) { broken = true; break; } ancestors.add(current); const parent = nodes.get(current); if (!parent) { broken = true; break; } current = parent.parentId; }
    const parent = nodes.get(node.parentId);
    if (parent && !broken) parent.children.push(node); else roots.push(node);
  }
  const sort = (items: FolderNode[]) => { items.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" })); items.forEach((item) => sort(item.children)); };
  sort(roots); return roots;
}

export function canMoveFolder(rows: FolderRow[], folderId: string, parentId: string): boolean {
  if (!parentId) return true;
  const parents = new Map(rows.map((row) => [row.id, row.parentId])); const seen = new Set<string>(); let current = parentId;
  while (current) { if (current === folderId || seen.has(current)) return false; seen.add(current); current = parents.get(current) ?? ""; }
  return true;
}

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
function docPath(id: string, organizationId: string) { return organizationId ? `/org/${encodeURIComponent(organizationId)}/documents/${encodeURIComponent(id)}` : `/documents/${encodeURIComponent(id)}`; }
function parseDrag(event: DragEvent<HTMLElement>): DraggedItem | null {
  try { const value = JSON.parse(event.dataTransfer.getData(DRAG_TYPE)) as Partial<DraggedItem>; return (value.kind === "folder" || value.kind === "document") && typeof value.id === "string" && value.id ? value as DraggedItem : null; } catch { return null; }
}
function beginDrag(event: DragEvent<HTMLElement>, value: DraggedItem) { event.dataTransfer.setData(DRAG_TYPE, JSON.stringify(value)); event.dataTransfer.effectAllowed = "move"; }

/** Highlight the matched part of a label while filtering. */
function Label({ text, query }: { text: string; query: string }) {
  const at = query ? text.toLowerCase().indexOf(query) : -1;
  if (at < 0) return <span className="wiki-tree__label" title={text}>{text}</span>;
  return <span className="wiki-tree__label" title={text}>{text.slice(0, at)}<mark>{text.slice(at, at + query.length)}</mark>{text.slice(at + query.length)}</span>;
}

type TreeContext = {
  rows: FolderRow[]; documentsByFolder: Map<string, DocumentRow[]>; counts: Map<string, number>; shortcuts: ReturnType<typeof useDocumentShortcuts>; onIcon?: (id: string, icon: string) => Promise<void>; query: string; expanded: Set<string>;
  selectedId: string | null; activeDocumentId: string | null; canWrite: boolean; organizationId: string;
  onToggle: (id: string) => void; onSelect: (id: string | null) => void; onOpenDocument: (document: DocumentRow) => void;
  onDrop: (event: DragEvent<HTMLElement>, parentId: string) => void; onRename: (node: FolderRow, name: string) => Promise<void>; onRequestMove: (target: MoveTarget) => void;
};

function DocumentItem({ document, depth, ctx }: { document: DocumentRow; depth: number; ctx: TreeContext }) {
  const current = ctx.activeDocumentId === document.id;
  return <li className="wiki-tree__item">
    <div className={cn("wiki-tree__row", current && "is-current")} style={{ paddingLeft: `min(36%, ${depth * INDENT + 26}px)` }}>
      <Link to={docPath(document.id, ctx.organizationId)} draggable={ctx.canWrite} onDragStart={(event) => beginDrag(event, { kind: "document", id: document.id })}
        onClick={(event) => { event.preventDefault(); ctx.onOpenDocument(document); }} aria-current={current ? "page" : undefined} role="button" aria-label={document.name} className="wiki-tree__link">
        <FileText className="wiki-tree__icon" aria-hidden="true" />
        <Label text={document.name} query={ctx.query} />
        {document.status === "draft" && <span className="wiki-tree__tag">Draft</span>}
        {document.restricted && <Lock className="wiki-tree__lock" aria-label="Restricted" />}
      </Link>
      {!ctx.canWrite && ctx.shortcuts.enabled && <span className="wiki-tree__actions">
        <button type="button" className="wiki-tree__star" aria-pressed={ctx.shortcuts.ids.has(document.id)}
          aria-label={`Favorite ${document.name}`} onClick={() => ctx.shortcuts.toggle(document.id)}>
          <Star size={15} aria-hidden="true" fill={ctx.shortcuts.ids.has(document.id) ? "currentColor" : "none"} />
        </button>
      </span>}
      {ctx.canWrite && <span className="wiki-tree__actions">
        <BfActionMenu label={`Actions for ${document.name}`} items={[
          ...(ctx.shortcuts.enabled ? [{ value: "favorite", label: ctx.shortcuts.ids.has(document.id) ? "Remove from favorites" : "Add to favorites", icon: <Star size={14} /> }] : []),
          { value: "move", label: "Move to folder…", icon: <FolderInput size={14} /> },
        ]} onSelect={value => {
          if (value === "favorite") ctx.shortcuts.toggle(document.id);
          else if (ctx.canWrite) ctx.onRequestMove({ kind: "document", document });
        }} />
      </span>}
    </div>
  </li>;
}

function FolderItem({ node, depth, ctx, ancestorMatched = false }: { node: FolderNode; depth: number; ctx: TreeContext; ancestorMatched?: boolean }) {
  const [dropActive, setDropActive] = useState(false);
  const [editing, setEditing] = useState(false); const [name, setName] = useState(node.name); const [busy, setBusy] = useState(false); const [error, setError] = useState("");
  useEffect(() => setName(node.name), [node.name]);
  const { query } = ctx;
  const folderMatched = ancestorMatched || Boolean(query && node.name.toLowerCase().includes(query));
  const open = Boolean(query) || ctx.expanded.has(node.id);
  const ownDocuments = ctx.documentsByFolder.get(node.id) ?? [];
  const shownDocuments = ownDocuments.filter((document) => !query || folderMatched || document.name.toLowerCase().includes(query));
  const shownChildren = node.children.filter((child) => !query || folderMatched || folderMatches(child, ctx.documentsByFolder, query));
  const expandable = node.children.length > 0 || ownDocuments.length > 0;
  const selected = ctx.selectedId === node.id;
  const total = ctx.counts.get(node.id) ?? 0;
  const [choosingIcon, setChoosingIcon] = useState(false);
  async function saveName() { if (!name.trim()) { setError("Folder name is required."); return; } setBusy(true); setError(""); try { await ctx.onRename(node, name.trim()); setEditing(false); } catch (failure) { setError(errorText(failure)); } finally { setBusy(false); } }
  const menu: Array<{ value: string; label: string; icon?: ReactNode }> = [
    { value: "new", label: "New document here", icon: <FilePlus2 size={14} /> },
    ...(ctx.onIcon ? [{ value: "icon", label: "Change folder icon", icon: <Palette size={14} /> }] : []),
    { value: "rename", label: "Rename folder", icon: <Pencil size={14} /> },
    { value: "move", label: "Move folder…", icon: <FolderInput size={14} /> },
  ];
  return <li className="wiki-tree__item">
    <div className={cn("wiki-tree__row", selected && "is-current")} data-drop-active={dropActive || undefined} style={{ paddingLeft: `min(32%, ${depth * INDENT + 4}px)` }}
      onDragOver={(event) => { if (ctx.canWrite && Array.from(event.dataTransfer.types || []).includes(DRAG_TYPE)) { event.preventDefault(); setDropActive(true); } }}
      onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropActive(false); }}
      onDrop={(event) => { setDropActive(false); ctx.onDrop(event, node.id); }}>
      {expandable ? <button type="button" className="wiki-tree__toggle" aria-label={open ? `Collapse ${node.name}` : `Expand ${node.name}`} aria-expanded={open} disabled={Boolean(query)} title={query ? "Folders are expanded while filtering" : undefined} onClick={() => ctx.onToggle(node.id)}>
        <ChevronRight size={14} aria-hidden="true" className={cn("wiki-tree__chevron", open && "is-open")} />
      </button> : <span className="wiki-tree__toggle" aria-hidden="true" />}
      <button type="button" className="wiki-tree__link" draggable={ctx.canWrite} onDragStart={(event) => beginDrag(event, { kind: "folder", id: node.id })} aria-current={selected ? "true" : undefined} onClick={() => ctx.onSelect(node.id)} title={node.name}>
        <FolderIcon icon={node.icon || (depth === 0 ? suggestedFolderIcon(node.name) : undefined)} open={open && expandable} />
        <Label text={node.name} query={query} />
        {node.restricted && <Lock className="wiki-tree__lock" aria-label="Restricted" />}
        {total > 0 && <span className="sr-only">{total} documents</span>}
      </button>
      {ctx.canWrite && <span className="wiki-tree__actions"><BfActionMenu label={`Actions for ${node.name}`} items={menu} onSelect={(value) => {
        setError("");
        if (value === "icon") setChoosingIcon(current => !current);
        else if (value === "rename") setEditing(true);
        else if (value === "move") ctx.onRequestMove({ kind: "folder", node });
        else if (value === "new") window.dispatchEvent(new CustomEvent("bifrost-docs:new-document", { detail: { folderId: node.id } }));
      }} /></span>}
    </div>
    {choosingIcon && ctx.onIcon && <FolderIconPicker value={node.icon} busy={busy} onClose={() => setChoosingIcon(false)}
      onPick={async icon => {
        setBusy(true); setError("");
        try { await ctx.onIcon?.(node.id, icon); setChoosingIcon(false); }
        catch (failure) { setError(errorText(failure)); }
        finally { setBusy(false); }
      }} />}
    {editing && <form className="wiki-tree__inline" style={{ marginLeft: depth * INDENT + 26 }} onSubmit={(event) => { event.preventDefault(); void saveName(); }}>
      <input aria-label={`Rename ${node.name}`} value={name} onChange={(event) => setName(event.target.value)} onKeyDown={(event) => { if (event.key === "Escape") { setName(node.name); setEditing(false); } }} autoFocus disabled={busy} />
      <BfButton type="submit" variant="ghost" aria-label="Save folder name" title="Save" disabled={busy} icon={<Check size={14} />} />
      <BfButton type="button" variant="ghost" aria-label="Cancel rename" title="Cancel" disabled={busy} icon={<X size={14} />} onClick={() => { setName(node.name); setEditing(false); setError(""); }} />
    </form>}
    {error && <p role="alert" className="wiki-tree__error" style={{ marginLeft: depth * INDENT + 26 }}>{error}</p>}
    {open && (shownChildren.length > 0 || shownDocuments.length > 0) && <ul className="wiki-tree__group" style={{ "--wiki-guide": `${depth * INDENT + 14}px` } as React.CSSProperties}>
      {shownChildren.map((child) => <FolderItem key={child.id} node={child} depth={depth + 1} ctx={ctx} ancestorMatched={folderMatched} />)}
      {shownDocuments.map((document) => <DocumentItem key={document.id} document={document} depth={depth + 1} ctx={ctx} />)}
    </ul>}
  </li>;
}

function folderMatches(node: FolderNode, documentsByFolder: Map<string, DocumentRow[]>, filter: string): boolean {
  return node.name.toLowerCase().includes(filter) || (documentsByFolder.get(node.id) ?? []).some((document) => document.name.toLowerCase().includes(filter)) || node.children.some((child) => folderMatches(child, documentsByFolder, filter));
}

function MoveDialog({ target, rows, onClose, onMoveFolder, onMoveDocument }: { target: MoveTarget; rows: FolderRow[]; onClose: () => void; onMoveFolder: (node: FolderRow, parentId: string) => Promise<void>; onMoveDocument: (document: DocumentRow, folderId: string) => Promise<void> }) {
  const current = target.kind === "folder" ? target.node.parentId : target.document.folderId;
  const [value, setValue] = useState(current || "__root__");
  const [busy, setBusy] = useState(false); const [error, setError] = useState("");
  const name = target.kind === "folder" ? target.node.name : target.document.name;
  const parents = new Map(rows.map(row => [row.id, row]));
  const pathOf = (row: FolderRow) => { const names: string[] = []; const seen = new Set<string>(); let walk = parents.get(row.parentId); while (walk && !seen.has(walk.id)) { seen.add(walk.id); names.unshift(walk.name); walk = parents.get(walk.parentId); } return names.join(" / "); };
  const options = [{ value: "__root__", label: "Top level", description: "Not inside a folder" }, ...[...rows].sort(byName)
    .filter(row => target.kind === "document" || (row.id !== target.node.id && canMoveFolder(rows, target.node.id, row.id)))
    .map(row => ({ value: row.id, label: row.name, description: pathOf(row) || undefined, keywords: [pathOf(row)] }))];
  async function save() {
    const destination = value === "__root__" ? "" : value;
    if (destination === (current || "")) { onClose(); return; }
    setBusy(true); setError("");
    try { if (target.kind === "folder") await onMoveFolder(target.node, destination); else await onMoveDocument(target.document, destination); onClose(); }
    catch (failure) { setError(errorText(failure)); setBusy(false); }
  }
  return <BfDialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }} title={`Move ${target.kind === "folder" ? "folder" : "document"}`} description={`Choose where “${name}” should live.`}
    footer={<><BfButton variant="secondary" disabled={busy} onClick={onClose}>Cancel</BfButton><BfButton disabled={busy} icon={<FolderInput size={15} />} onClick={() => void save()}>{busy ? "Moving…" : "Move"}</BfButton></>}>
    <BfCombobox label="Destination folder" options={options} value={value} onValueChange={setValue} searchPlaceholder="Search folders" placeholder="Choose a folder" />
    {error && <BfAlert tone="danger" title="Move failed">{error}</BfAlert>}
  </BfDialog>;
}

export function DocumentSidebar({ selectedFolderId, onSelect, isAdmin = false, canWrite = false, onNavigate, state }: { selectedFolderId: string | null; onSelect: (folderId: string | null) => void; isAdmin?: boolean; canWrite?: boolean; onNavigate?: () => void; state?: DocumentNavigationState }) {
  const { pathname } = useLocation();
  const documentOpen = /\/documents\/[^/]+$/.test(pathname) && !pathname.endsWith("/documents/new");
  const scopedDocument = useMatch("/org/:orgId/documents/:id");
  const globalDocument = useMatch("/documents/:id");
  const routeDocumentId = scopedDocument?.params.id ?? globalDocument?.params.id ?? null;
  const activeDocumentId = routeDocumentId === "new" ? null : routeDocumentId;
  const navigate = useNavigate(); const folderMove = useWorkflowMutation("functions/folders.py::docs_move_document_folder"); const updateDocument = useWorkflowMutation(documentMutationRefs.update); const updateDraft = useWorkflowMutation("functions/authoring.py::docs_update_draft"); const { organizationId, selected, viewerId } = useDocsOrganizations();
  const localState = useDocumentNavigationState(organizationId, viewerId);
  const { filter, setFilter, expanded, setExpanded, revealSelection } = state ?? localState;
  const index = useDocumentIndexContext();
  const [notice, setNotice] = useState(""); const [actionError, setActionError] = useState(""); const [adding, setAdding] = useState(false); const [newName, setNewName] = useState(""); const [saving, setSaving] = useState(false); const [moveTarget, setMoveTarget] = useState<MoveTarget | null>(null);
  const treeRef = useRef<HTMLDivElement>(null);
  useEffect(() => { setNotice(""); setActionError(""); setAdding(false); setNewName(""); setMoveTarget(null); }, [organizationId, viewerId]);

  const loading = !index || (index.loading && !index.loaded);
  const error = index?.error ?? "";
  const rows: FolderRow[] = index?.folders ?? [];
  const documents = index?.documents ?? [];
  const roots = useMemo(() => buildFolderTree(rows), [rows]);
  const documentsByFolder = useMemo(() => {
    const map = new Map<string, DocumentRow[]>(); const known = new Set(rows.map(row => row.id));
    for (const document of documents) { const key = known.has(document.folderId) ? document.folderId : ""; map.set(key, [...(map.get(key) ?? []), document]); }
    map.forEach(list => list.sort(byName)); return map;
  }, [documents, rows]);
  const counts = useMemo(() => {
    const totals = new Map<string, number>();
    const visit = (node: FolderNode): number => { const total = (documentsByFolder.get(node.id)?.length ?? 0) + node.children.reduce((sum, child) => sum + visit(child), 0); totals.set(node.id, total); return total; };
    roots.forEach(visit); return totals;
  }, [roots, documentsByFolder]);
  const shortcuts = useDocumentShortcuts(viewerId, organizationId, documents, activeDocumentId);
  const query = filter.trim().toLowerCase();
  const visibleRoots = useMemo(() => query ? roots.filter((node) => folderMatches(node, documentsByFolder, query)) : roots, [roots, documentsByFolder, query]);
  const unfiled = (documentsByFolder.get("") ?? []).filter((document) => !query || document.name.toLowerCase().includes(query));

  const activeFolderId = documents.find((document) => document.id === activeDocumentId)?.folderId ?? selectedFolderId;
  const revealPath = useMemo(() => {
    const parents = new Map(rows.map((row) => [row.id, row.parentId]));
    const path: string[] = []; const seen = new Set<string>();
    let current = activeFolderId;
    while (current && parents.has(current) && !seen.has(current)) { seen.add(current); path.push(current); current = parents.get(current) ?? null; }
    return JSON.stringify(path);
  }, [rows, activeFolderId]);
  useEffect(() => {
    if (!index?.loaded) return;
    revealSelection(JSON.stringify([activeDocumentId, selectedFolderId, revealPath]), new Set<string>(JSON.parse(revealPath)));
  }, [revealPath, activeDocumentId, selectedFolderId, index?.loaded, revealSelection]);
  useEffect(() => {
    const tree = treeRef.current;
    if (!tree) return;
    const selection = tree.querySelector('[aria-current="page"]') ?? tree.querySelector('[aria-current="true"]');
    if (!selection) return;
    const viewport = tree.getBoundingClientRect(); if (!viewport.height) return;
    const row = selection.getBoundingClientRect();
    if (row.top < viewport.top) tree.scrollTop += row.top - viewport.top - 48;
    else if (row.bottom > viewport.bottom) tree.scrollTop += row.bottom - viewport.bottom + 48;
  }, [activeDocumentId, selectedFolderId, expanded, filter, roots, documents]);

  function toggleFolder(id: string) { setExpanded((previous) => { const next = new Set(previous); if (next.has(id)) next.delete(id); else next.add(id); return next; }); }
  function collapseAll() { setExpanded(new Set()); }
  function expandAll() { setExpanded(new Set(rows.map(row => row.id))); }
  const allCollapsed = rows.length > 0 && rows.every(row => !expanded.has(row.id));
  const refresh = () => index?.reload();
  async function create() { if (!organizationId) { setActionError("Choose an organization before creating a folder."); return; } if (!newName.trim()) { setActionError("Folder name is required."); return; } setSaving(true); setActionError(""); try { await tables.insert("docs-document-folders", { organization_id: organizationId, source_system: "bifrost", source_id: crypto.randomUUID(), source_updated_at: new Date().toISOString(), name: newName.trim(), parent_id: selectedFolderId ?? "", ancestor_ids: [], restricted: false, raw: null }); setNewName(""); setAdding(false); await refresh(); } catch (failure) { setActionError(errorText(failure)); } finally { setSaving(false); } }
  async function rename(node: FolderRow, name: string) { if (!organizationId) throw new Error("Choose an organization before editing folders."); await tables.update("docs-document-folders", node.id, { name }, organizationId); await refresh(); if (node.sourceSystem && node.sourceSystem !== "bifrost") setNotice("Imported folders keep IT Glue as their source; a later source change can replace this name."); }
  async function move(node: FolderRow, parentId: string) { if (!organizationId) throw new Error("Choose an organization before editing folders."); if (!canMoveFolder(rows, node.id, parentId)) throw new Error("A folder cannot be moved into itself or its descendants."); await folderMove.mutate({ folder_id: node.id, parent_id: parentId || null }); await refresh(); if (node.sourceSystem && node.sourceSystem !== "bifrost") setNotice("Imported folders keep IT Glue as their source; a later source change can move it back."); }
  async function moveDocument(document: DocumentRow, folderId: string) { if (!organizationId) throw new Error("Choose an organization before moving documents."); if (document.folderId === folderId) return; const values = { document_id: document.id, folder_id: folderId || null }; if (document.sourceSystem === "bifrost" && document.status === "draft") await updateDraft.mutate(values); else await updateDocument.mutate(values); await refresh(); if (document.sourceSystem && document.sourceSystem !== "bifrost") setNotice("Imported documents keep IT Glue as their source; a later source change can move it back."); }
  function openDocument(document: DocumentRow) { navigate(docPath(document.id, organizationId)); onNavigate?.(); }
  function drop(event: DragEvent<HTMLElement>, parentId: string) { if (!canWrite) return; event.preventDefault(); const dragged = parseDrag(event); if (!dragged) return; if (dragged.kind === "folder") { const folder = rows.find((row) => row.id === dragged.id); if (folder && canMoveFolder(rows, folder.id, parentId)) void move(folder, parentId).catch((failure) => setActionError(errorText(failure))); } else { const document = documents.find((row) => row.id === dragged.id); if (document) void moveDocument(document, parentId).catch((failure) => setActionError(errorText(failure))); } }
  useEffect(() => {
    const onNew = (event: Event) => { const folderId = (event as CustomEvent<{ folderId?: string }>).detail?.folderId ?? ""; navigate(`/org/${encodeURIComponent(organizationId)}/documents/new${folderId ? `?folder=${encodeURIComponent(folderId)}` : ""}`); onNavigate?.(); };
    window.addEventListener("bifrost-docs:new-document", onNew);
    return () => window.removeEventListener("bifrost-docs:new-document", onNew);
  }, [navigate, organizationId, onNavigate]);

  async function setFolderIcon(id: string, icon: string) {
    if (!isAdmin || !canWrite || !organizationId) return;
    await tables.update("docs-document-folders", id, { icon }, organizationId);
    await refresh();
  }
  const ctx: TreeContext = { rows, documentsByFolder, counts, shortcuts, onIcon: isAdmin && canWrite ? setFolderIcon : undefined, query, expanded, selectedId: selectedFolderId, activeDocumentId, canWrite, organizationId, onToggle: toggleFolder, onSelect, onOpenDocument: openDocument, onDrop: drop, onRename: rename, onRequestMove: setMoveTarget };
  const allCurrent = !selectedFolderId && !documentOpen && !pathname.endsWith("/documents/new");
  return <aside aria-label="Document folders" className="document-sidebar wiki-tree">
    <div className="wiki-tree__header">
      <div className="wiki-tree__title"><BookOpen size={16} aria-hidden="true" /><span>Documents</span>
        <span className="wiki-tree__header-actions">
          {canWrite && organizationId && <Link className="wiki-tree__icon-button" to={`/org/${encodeURIComponent(organizationId)}/documents/new${selectedFolderId ? `?folder=${encodeURIComponent(selectedFolderId)}` : ""}`} aria-label="New document" title="New document" onClick={() => onNavigate?.()}><FilePlus2 size={16} aria-hidden="true" /></Link>}
          {canWrite && <button type="button" className="wiki-tree__icon-button document-sidebar__add" aria-label="New folder" title={selectedFolderId ? "New folder inside the selected folder" : "New folder"} disabled={!organizationId} onClick={() => { setAdding(true); setActionError(""); }}><FolderPlus size={16} aria-hidden="true" /></button>}
        </span>
      </div>
      <label className="wiki-tree__search">
        <Search size={14} aria-hidden="true" />
        <span className="sr-only">Filter documents</span>
        <input type="search" aria-label="Filter documents" value={filter} onChange={(event) => setFilter(event.target.value)} placeholder="Filter pages…" disabled={!organizationId} />
        {filter && <button type="button" aria-label="Clear filter" onClick={() => setFilter("")}><X size={13} aria-hidden="true" /></button>}
      </label>
      {adding && <form className="wiki-tree__inline wiki-tree__create" onSubmit={(event) => { event.preventDefault(); void create(); }}>
        <FolderPlus size={14} aria-hidden="true" />
        <input aria-label="New folder" placeholder={selectedFolderId ? "Folder name (inside selection)" : "Folder name"} value={newName} onChange={event => setNewName(event.target.value)} onKeyDown={event => { if (event.key === "Escape") { setAdding(false); setNewName(""); } }} autoFocus disabled={saving} />
        <BfButton type="submit" variant="ghost" aria-label="Create" title="Create folder" disabled={saving} icon={<Check size={14} />} />
        <BfButton type="button" variant="ghost" aria-label="Cancel" title="Cancel" disabled={saving} icon={<X size={14} />} onClick={() => { setAdding(false); setNewName(""); }} />
      </form>}
      <button type="button" className={cn("wiki-tree__row wiki-tree__all", allCurrent && "is-current")} onDragOver={(event) => { if (canWrite && organizationId) event.preventDefault(); }} onDrop={(event) => drop(event, "")} onClick={() => onSelect(null)} aria-current={allCurrent ? "true" : undefined}>
        <FileText className="wiki-tree__icon" aria-hidden="true" /><span className="wiki-tree__label">All documents</span>{documents.length > 0 && <span className="wiki-tree__count">{documents.length}</span>}
      </button>
      {notice && <div className="wiki-tree__notice" role="status"><span>{notice}</span><button type="button" aria-label="Dismiss" onClick={() => setNotice("")}><X size={13} /></button></div>}
      {actionError && <BfAlert tone="danger" title="Folder action failed">{actionError}</BfAlert>}
      {error && <BfAlert tone="danger" title="Document navigation could not load">{error}<div className="mt-2"><BfButton variant="secondary" icon={<RefreshCw size={15} />} onClick={() => void refresh()}>Retry</BfButton></div></BfAlert>}
    </div>
    <div ref={treeRef} className="document-sidebar__tree wiki-tree__scroll" aria-label="Document tree" aria-busy={loading}>
      {!organizationId ? <p className="wiki-tree__empty">Choose an organization to browse its documents.</p>
        : loading ? <div className="wiki-tree__skeleton" aria-hidden="true">{Array.from({ length: 9 }, (_, i) => <span key={i} style={{ width: `${55 + ((i * 37) % 40)}%`, marginLeft: (i % 3) * 14 }} />)}<p className="sr-only">Loading documents…</p></div>
        : error ? null
        : roots.length === 0 && documents.length === 0 ? <p className="wiki-tree__empty">No documents yet for {selected?.name ?? "this organization"}.</p>
        : query && !visibleRoots.length && !unfiled.length ? <p role="status" className="wiki-tree__empty">No titles match “{filter.trim()}”.</p>
        : <>
          {!query && <DocumentShortcuts shortcuts={shortcuts} onOpen={openDocument} />}
          <ul className="wiki-tree__root">
          {visibleRoots.map((node) => <FolderItem key={node.id} node={node} depth={0} ctx={ctx} />)}
          {unfiled.map((document) => <DocumentItem key={document.id} document={document} depth={0} ctx={{ ...ctx }} />)}
        </ul></>}
    </div>
    {rows.length > 0 && !query && <div className="wiki-tree__footer">
      <button type="button" onClick={allCollapsed ? expandAll : collapseAll}>{allCollapsed ? "Expand all" : "Collapse all"}</button>
      <span>{rows.length} folder{rows.length === 1 ? "" : "s"} · {documents.length} document{documents.length === 1 ? "" : "s"}</span>
    </div>}
    {moveTarget && <MoveDialog target={moveTarget} rows={rows} onClose={() => setMoveTarget(null)} onMoveFolder={move} onMoveDocument={moveDocument} />}
  </aside>;
}
