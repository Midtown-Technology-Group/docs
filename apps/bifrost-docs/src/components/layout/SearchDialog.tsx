import { useEffect, useId, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { BfButton } from "@/components/bifrost/BfButton";
import { BfAlert } from "@/components/bifrost/BfAlert";
import { catalogSearchKinds, isRackKind, searchKindLabel, searchKinds, useCatalogSearch, type CatalogSearchResult } from "@/lib/catalog-search";
import { useDocsOrganizations } from "./useDocsOrganizations";

export type { CatalogSearchResult } from "@/lib/catalog-search";

type SearchDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title?: string;
  description?: string;
  organizationScope?: string;
  container?: HTMLElement | null;
  targetType?: string;
  excludedRecord?: { id: string; kind: string };
  onSelect?: (result: CatalogSearchResult) => void | Promise<void>;
};

function resultPath(result: CatalogSearchResult) {
  return `${result.organizationId ? `/org/${result.organizationId}` : ""}/${result.kind}/${result.id}`;
}

export function SearchDialog({ open, onOpenChange, title = "Search the catalog", description, organizationScope, container, targetType, excludedRecord, onSelect }: SearchDialogProps) {
  const navigate = useNavigate();
  const descriptionId = useId();
  const { organizationId, mode, organizations } = useDocsOrganizations();
  const [query, setQuery] = useState("");
  const [selectedKind, setKind] = useState("all");
  const [targetKind, assetType] = targetType?.split(":") ?? [];
  const kind = targetKind || selectedKind;
  const [global, setGlobal] = useState(!organizationId);
  const [includeDisabled, setIncludeDisabled] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [selectionError, setSelectionError] = useState("");
  const [preview, setPreview] = useState<CatalogSearchResult | null>(null);
  useEffect(() => { if (open) { setGlobal(!organizationId); setPreview(null); } }, [open, organizationId]);
  const scope = organizationScope ?? (mode.kind === "fixed" || !global ? organizationId : "");
  const minimumLength = onSelect ? 1 : 2;
  const { results, loading, error, hasMore, showMore, loadOnScroll, retry } = useCatalogSearch(query,
    { scope, kind, assetType, includeDisabled, excludedRecord, racks: !onSelect }, open && (organizationScope === undefined || !!scope), minimumLength);

  function chooseKind(kind: string) {
    setKind(kind);
    setPreview(null);
  }

  async function selectResult(result: CatalogSearchResult) {
    if (!onSelect || selecting) return;
    setSelecting(true); setSelectionError("");
    try { await onSelect(result.kind === "configurations" ? { ...result, kind: "flexible-assets" } : result); }
    catch (failure) { setSelectionError(failure instanceof Error ? failure.message : String(failure)); }
    finally { setSelecting(false); }
  }

  function submit(event: React.FormEvent) {
    event.preventDefault();
    // The browse page filters by name. Open a card-only match directly.
    const cardOnly = (kind === "flexible-assets" || kind === "configurations") &&
      results.length > 0 && !results.some(result => result.name.toLowerCase().includes(query.trim().toLowerCase()));
    if (kind === "all" || onSelect || cardOnly || isRackKind(kind)) {
      const first = results[0];
      if (!first || loading) return;
      if (onSelect) { void selectResult(first); return; }
      navigate(resultPath(first)); onOpenChange(false);
      return;
    }
    const params = new URLSearchParams({ q: query.trim() });
    navigate(`${scope ? `/org/${scope}/${kind === "flexible-assets" ? "assets" : kind}` : `/global/${kind}`}?${params}`);
    onOpenChange(false);
  }

  return <Dialog open={open} onOpenChange={onOpenChange}>
    <DialogContent container={container} className={onSelect ? "sm:max-w-lg" : "sm:max-w-3xl"} aria-describedby={description ? descriptionId : undefined}>
      <DialogHeader><DialogTitle>{title}</DialogTitle>{description && <DialogDescription id={descriptionId}>{description}</DialogDescription>}</DialogHeader>
      <form onSubmit={submit} className="grid gap-4" aria-busy={selecting || loading || undefined}>
        <Input autoFocus aria-label="Search query" placeholder={onSelect ? "Search records…" : "Search records and document content…"} value={query} onChange={event => { setQuery(event.target.value); setPreview(null); }} />
        {!targetType && <div className="flex flex-wrap gap-2" role="group" aria-label="Record type">
          <Button size="sm" type="button" variant={kind === "all" ? "default" : "outline"} aria-pressed={kind === "all"} onClick={() => chooseKind("all")}>All records</Button>
          {(onSelect ? searchKinds : catalogSearchKinds).map(item => <Button key={item} size="sm" type="button" variant={kind === item ? "default" : "outline"} aria-pressed={kind === item} onClick={() => chooseKind(item)}>{searchKindLabel(item)}</Button>)}
        </div>}
        {!onSelect && <div className="flex flex-wrap items-center justify-between gap-3">
          {mode.kind === "picker" && organizationId
            ? <Button type="button" variant="outline" size="sm" onClick={() => { setGlobal(value => !value); setPreview(null); }}>{global ? "All organizations" : organizations.find(org => org.id === organizationId)?.name ?? "Current organization"}</Button>
            : <span className="text-sm text-muted-foreground">{scope ? "Current organization" : "All organizations"}</span>}
          <label className="flex min-h-9 items-center gap-2 text-sm"><input type="checkbox" checked={includeDisabled} onChange={event => { setIncludeDisabled(event.target.checked); setPreview(null); }} />Include disabled records</label>
        </div>}
        {error && <BfAlert tone="danger" title="Some results could not load">{error}<Button variant="outline" type="button" onClick={retry}>Retry</Button></BfAlert>}
        {selectionError && <BfAlert tone="danger" title="Could not link record">{selectionError}</BfAlert>}
        <div aria-live="polite">
          {selecting ? <p className="text-sm text-muted-foreground">Linking record…</p>
            : loading && !results.length ? <p className="text-sm text-muted-foreground">Searching…</p>
            : query.trim().length < minimumLength ? <p className="text-sm text-muted-foreground">{onSelect ? "Enter a record name or keyword." : "Type at least two characters to search."}</p>
            : !results.length && !error ? <p className="text-sm text-muted-foreground">No matching records.</p> : null}
        </div>
        {results.length > 0 && <div className={onSelect ? "grid gap-4" : "grid gap-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]"}>
          <div className="grid max-h-72 gap-3 overflow-auto overscroll-contain" aria-label="Search results" onScroll={loadOnScroll}>
            {onSelect ? results.map(result => <BfButton key={`${result.kind}:${result.id}`} className="search-result-select" variant="ghost" type="button" disabled={selecting} aria-label={`Link ${result.name}`} onClick={() => { void selectResult(result); }}>
              <span className="min-w-0 text-left">
                <span className="block truncate text-sm font-medium">{result.name}</span>
                <span className="block truncate text-xs text-muted-foreground">{searchKindLabel(result.kind)}{result.preview && ` · ${result.preview}`}</span>
              </span>
            </BfButton>) : catalogSearchKinds.map(item => {
              const group = results.filter(result => result.kind === item);
              if (!group.length) return null;
              return <section key={item}><h3 className="mb-1 text-xs font-semibold uppercase text-muted-foreground">{searchKindLabel(item)}</h3>
                {group.map(result => <div key={result.id} className="flex items-center gap-2">
                  <Link to={resultPath(result)} className="flex min-h-10 min-w-0 flex-1 flex-col rounded px-2 py-1 hover:bg-muted" onFocus={() => setPreview(result)} onMouseEnter={() => setPreview(result)} onClick={() => onOpenChange(false)}>
                    <span className="truncate text-sm font-medium">{result.name}</span>
                    <span className="truncate text-xs text-muted-foreground">{organizations.find(org => org.id === result.organizationId)?.name ?? ""}</span>
                  </Link>
                  <Button size="sm" variant="ghost" type="button" aria-label={`Preview ${result.name}`} onClick={() => setPreview(result)}>Preview</Button>
                </div>)}
              </section>;
            })}
          </div>
          {!onSelect && <aside className="h-48 overflow-y-auto rounded border border-border p-3 text-sm" aria-label="Record preview">
            {preview ? <><h3 className="mb-2 font-semibold">{preview.name}</h3><p className="break-words text-muted-foreground">{preview.preview || "Open the record to view its details."}</p></>
              : <p className="text-muted-foreground">Focus a result or choose Preview to see its details.</p>}
          </aside>}
        </div>}
        <div className="flex justify-end gap-2">
          {hasMore && <Button variant="outline" type="button" className="mr-auto" onClick={showMore} disabled={loading || selecting}>{loading ? "Loading more…" : "Show more results"}</Button>}
          <Button type="button" variant="outline" disabled={selecting} onClick={() => onOpenChange(false)}>Cancel</Button>
          {kind !== "all" && !onSelect && <Button type="submit">Search</Button>}
        </div>
      </form>
    </DialogContent>
  </Dialog>;
}
