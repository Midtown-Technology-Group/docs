import { useEffect, useRef, useState, type UIEvent } from "react";
import { catalogEntry, catalogEnabledWhere, CONFIGURATION_ASSET_TYPE_ID } from "./catalog";
import { tables } from "./data";

export const searchKinds = ["documents", "passwords", "configurations", "locations", "domains", "ssl-certificates", "flexible-assets"] as const;
/** Racks open their own pages; they are found by search but cannot be linked as related items. */
export const catalogSearchKinds = [...searchKinds, "racks", "rack-devices"] as const;
type SearchKind = typeof catalogSearchKinds[number];
const rackKinds = { racks: { label: "Racks", table: "docs-racks" }, "rack-devices": { label: "Rack equipment", table: "docs-rack-devices" } };
export const isRackKind = (kind: string): kind is keyof typeof rackKinds => kind in rackKinds;
export type SearchKindFilter = SearchKind | "all";
export const searchKindLabel = (kind: SearchKind) => kind === "configurations" ? "Configurations" : isRackKind(kind) ? rackKinds[kind].label : catalogEntry(kind).label;
const searchPageSize = 8;
const queryPageSize = 50;

export type CatalogSearchResult = {
  id: string; kind: SearchKind; name: string; organizationId: string; preview: string; sourceId: string;
};

const searchFields: Record<SearchKind, string[]> = {
  documents: ["content"],
  configurations: ["integration_card_search", "hostname", "ip_address"],
  "flexible-assets": ["integration_card_search", "hostname", "ip_address"],
  locations: ["address_1", "city", "postal_code", "notes"],
  passwords: ["username"],
  "ssl-certificates": ["host"],
  domains: ["registrar_name"],
  racks: ["room", "serial_number", "asset_tag"],
  "rack-devices": ["serial_number", "asset_tag", "model"],
};

function searchSnippet(value: unknown) {
  return String(value ?? "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 240);
}

type SearchOptions = {
  scope: string; kind?: string; assetType?: string; includeDisabled?: boolean;
  excludedRecord?: { id: string; kind: string };
  /** Also search racks and rack equipment. */
  racks?: boolean;
};

type SearchCursor = { filterIndex: number; offset: number; pending?: CatalogSearchResult };
type SearchGroup = {
  seen: ReadonlySet<string>;
  next: SearchCursor | null;
  error: string;
};

async function searchCatalogPage(query: string, options: SearchOptions, signal: AbortSignal, previous?: SearchResponse, retry = false) {
  const { scope, kind = "all", assetType, includeDisabled, excludedRecord, racks } = options;
  const kinds = (racks ? catalogSearchKinds : searchKinds).filter(item => kind === "all" ? item !== "configurations" : item === kind);
  const excludedKind = excludedRecord?.kind === "configurations" ? "flexible-assets" : excludedRecord?.kind;
  const term = query.toLowerCase();
  const pages = await Promise.all(kinds.map(async (kind) => {
    const group = previous?.groups.get(kind);
    const shouldContinue = group?.next && retry === Boolean(group.error);
    if (group && !shouldContinue) return { kind, group, results: [] };
    const table = isRackKind(kind) ? rackKinds[kind].table : catalogEntry(kind).table;
    const recordKind = isRackKind(kind) ? kind : catalogEntry(kind).kind;
    const seen = new Set(group?.seen);
    const start = group?.next ?? { filterIndex: 0, offset: 0 };
    const results = start.pending ? [start.pending] : [];
    if (start.pending) seen.add(start.pending.id);
    const fields = query.length === 1 ? [] : searchFields[kind];
    const filters = [{ name: { starts_with: query } }, { name: { contains: query } }, ...fields.map(field => ({ [field]: { contains: query } }))];
    const where = {
      ...(scope ? { organization_id: scope } : {}),
      ...(assetType ? { flexible_asset_type_id: assetType } : {}),
      ...(kind === "configurations" ? { flexible_asset_type_id: CONFIGURATION_ASSET_TYPE_ID } : {}),
      ...(isRackKind(kind) ? {} : catalogEnabledWhere(catalogEntry(kind).kind, includeDisabled)),
    };
    let next = start;
    try {
      for (let filterIndex = start.filterIndex; filterIndex < filters.length && !signal.aborted; filterIndex++) {
        let offset = filterIndex === start.filterIndex ? start.offset : 0;
        let pageSize = searchPageSize + 1;
        while (!signal.aborted) {
          const pageOffset = offset;
          next = { filterIndex, offset };
          const response = await tables.query(table, { where: { ...where, ...filters[filterIndex] }, limit: pageSize, offset, skip_count: true, order_by: "name", order_dir: "asc" });
          const rows = response.documents ?? [];
          for (const row of rows) {
            offset++;
            const data = row.data ?? {};
            if (seen.has(row.id) || (scope && data.organization_id !== scope)) continue;
            if (where.flexible_asset_type_id && data.flexible_asset_type_id !== where.flexible_asset_type_id) continue;
            if (row.id === excludedRecord?.id && recordKind === excludedKind) continue;
            if (!includeDisabled && (data.is_enabled === false || data.archived === true)) continue;
            const cardMatch = typeof data.integration_card_search === "string"
              ? data.integration_card_search.split("\n").find(line => line.toLowerCase().includes(term))
              : undefined;
            const preview = kind === "documents" ? data.content : kind === "passwords" ? data.username
              : cardMatch || fields.map(field => data[field]).find(value => typeof value === "string" && value.toLowerCase().includes(term)) || data.notes;
            const result = {
              id: row.id, kind, name: String(data.name ?? row.id), organizationId: String(data.organization_id ?? scope),
              sourceId: typeof data.source_id === "string" && data.source_id ? data.source_id : row.id,
              preview: searchSnippet(preview),
            };
            // Keep the lookahead match so the next page can use it without fetching it again.
            if (results.length === searchPageSize) {
              const exhausted = rows.length < pageSize && offset === pageOffset + rows.length;
              const next = exhausted ? { filterIndex: filterIndex + 1, offset: 0 } : { filterIndex, offset };
              return { kind, group: { seen, next: { ...next, pending: result }, error: "" }, results };
            }
            seen.add(row.id);
            results.push(result);
          }
          if (rows.length < pageSize) break;
          pageSize = queryPageSize;
        }
      }
    } catch (failure) {
      const error = `${searchKindLabel(kind)}: ${failure instanceof Error ? failure.message : String(failure)}`;
      return { kind, group: { seen, next, error }, results };
    }
    return { kind, group: { seen, next: null, error: "" }, results };
  }));

  const rank = (result: CatalogSearchResult) => {
    const name = result.name.toLowerCase();
    if (name === term) return 0;
    if (name.startsWith(term)) return 1;
    return name.includes(term) ? 2 : 3;
  };
  return {
    results: [...(previous?.results ?? []), ...pages.flatMap(page => page.results).sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name))],
    groups: new Map(pages.map(page => [page.kind, page.group])),
    hasMore: pages.some(page => page.group.next && !page.group.error),
    error: pages.map(page => page.group.error).filter(Boolean).join(" · "),
  };
}

type SearchResponse = { results: CatalogSearchResult[]; groups: ReadonlyMap<SearchKind, SearchGroup>; hasMore: boolean; error: string };
type SearchRequest = { key: string; page: number; attempt: number };
type CompletedSearch = SearchRequest & { data: SearchResponse };
const noResults: CatalogSearchResult[] = [];

export function useCatalogSearch(query: string, { scope, kind, assetType, includeDisabled, excludedRecord, racks }: SearchOptions, enabled: boolean, minimumLength = 2) {
  const term = query.trim();
  const excludedId = excludedRecord?.id;
  const excludedKind = excludedRecord?.kind;
  const key = JSON.stringify([term, scope, kind, assetType, includeDisabled, excludedId, excludedKind, racks]);
  const [request, setRequest] = useState<SearchRequest>({ key, page: 0, attempt: 0 });
  const page = request.key === key ? request.page : 0;
  const attempt = request.key === key ? request.attempt : 0;
  const lastResponse = useRef<CompletedSearch>();
  const [response, setResponse] = useState<CompletedSearch>();
  const searching = enabled && term.length >= minimumLength;
  const current = searching && response?.key === key ? response : undefined;
  const loading = searching && (current?.page !== page || current.attempt !== attempt);
  useEffect(() => {
    if (!searching) {
      lastResponse.current = undefined;
      return;
    }
    const previous = lastResponse.current?.key === key ? lastResponse.current : undefined;
    if (previous?.page === page && previous.attempt === attempt) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      const data = await searchCatalogPage(term, {
        scope, kind, assetType, includeDisabled, racks,
        excludedRecord: excludedId && excludedKind ? { id: excludedId, kind: excludedKind } : undefined,
      }, controller.signal, previous?.data, previous !== undefined && previous.attempt !== attempt);
      if (controller.signal.aborted) return;
      const next = { key, page, attempt, data };
      lastResponse.current = next;
      setResponse(next);
    }, page === 0 && attempt === 0 ? 200 : 0);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [searching, term, key, scope, kind, assetType, includeDisabled, excludedId, excludedKind, racks, page, attempt]);

  function showMore() {
    if (loading || !current?.data.hasMore) return;
    setRequest({ key, page: page + 1, attempt });
  }

  function loadOnScroll(event: UIEvent<HTMLElement>) {
    const { scrollHeight, scrollTop, clientHeight } = event.currentTarget;
    if (scrollHeight - scrollTop - clientHeight <= 48) showMore();
  }

  return {
    results: current?.data.results ?? noResults,
    hasMore: current?.data.hasMore ?? false,
    error: current?.data.error ?? "",
    loading,
    showMore,
    loadOnScroll,
    retry: () => { if (!loading && current?.data.error) setRequest({ key, page, attempt: attempt + 1 }); },
  };
}
