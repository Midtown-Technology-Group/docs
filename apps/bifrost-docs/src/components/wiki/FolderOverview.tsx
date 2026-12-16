import { useMemo, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { Folder, Lock } from "lucide-react";
import { DocumentBreadcrumbs } from "./DocumentReader";
import { folderTrail, useDocumentIndexContext } from "./documentIndex";
import "./FolderOverview.css";

/** Header and child-folder cards for the documents index of one folder (or the root). */
export function FolderOverview({ organizationId, folderId, actions, total }: { organizationId: string; folderId: string | null; actions?: ReactNode; total?: number }) {
  const index = useDocumentIndexContext();
  const folders = index?.folders ?? [];
  const documents = index?.documents ?? [];
  const current = folderId ? folders.find(folder => folder.id === folderId) ?? null : null;
  const trail = folderTrail(folders, folderId);
  const children = useMemo(() => {
    const known = new Set(folders.map(folder => folder.id));
    const parentOf = (id: string) => { const parent = folders.find(folder => folder.id === id)?.parentId ?? ""; return known.has(parent) ? parent : ""; };
    const totals = new Map<string, number>();
    for (const document of documents) {
      let walk = known.has(document.folderId) ? document.folderId : ""; const seen = new Set<string>();
      while (walk && !seen.has(walk)) { seen.add(walk); totals.set(walk, (totals.get(walk) ?? 0) + 1); walk = parentOf(walk); }
    }
    return folders.filter(folder => (known.has(folder.parentId) ? folder.parentId : "") === (folderId ?? ""))
      .map(folder => ({ ...folder, total: totals.get(folder.id) ?? 0, subfolders: folders.filter(child => child.parentId === folder.id).length }))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));
  }, [folders, documents, folderId]);
  const base = `/org/${encodeURIComponent(organizationId)}/documents`;
  const loadingName = Boolean(folderId) && !current && !index?.loaded;
  const title = current?.name ?? (folderId ? "Folder unavailable" : "All documents");
  return <section className="folder-overview">
    {folderId && <div className="folder-overview__top"><DocumentBreadcrumbs organizationId={organizationId} folderId={trail.length > 1 ? trail[trail.length - 2].id : null} /></div>}
    <div className="folder-overview__heading"><div>
      {loadingName ? <h1><span className="folder-overview__placeholder" aria-label="Loading folder" /></h1> : <h1>{title}</h1>}
      <p>{folderId ? `${children.length ? `${children.length} folder${children.length === 1 ? "" : "s"} · ` : ""}${typeof total === "number" ? `${total} document${total === 1 ? "" : "s"} in this folder` : ""}`
        : index?.loaded ? [`${documents.length.toLocaleString()} document${documents.length === 1 ? "" : "s"}`, folders.length ? `${folders.length.toLocaleString()} folder${folders.length === 1 ? "" : "s"}` : ""].filter(Boolean).join(" across ") : "Loading documents…"}</p>
    </div>{actions && <div className="folder-overview__actions">{actions}</div>}</div>
    {children.length > 0 && <div className="folder-overview__grid" role="list" aria-label={folderId ? "Subfolders" : "Folders"}>
      {children.map(folder => <Link role="listitem" key={folder.id} className="folder-card" to={`${base}?folder=${encodeURIComponent(folder.id)}`}>
        <span className="folder-card__icon"><Folder size={18} aria-hidden="true" /></span>
        <span className="folder-card__text"><span className="folder-card__name" title={folder.name}>{folder.name}{folder.restricted && <Lock size={12} aria-label="Restricted" />}</span>
          <span className="folder-card__meta">{folder.total} doc{folder.total === 1 ? "" : "s"}{folder.subfolders ? ` · ${folder.subfolders} folder${folder.subfolders === 1 ? "" : "s"}` : ""}</span></span>
      </Link>)}
    </div>}
  </section>;
}
