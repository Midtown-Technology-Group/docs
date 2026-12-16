/**
 * Test double for the document tree's two table reads. Tests describe the tree as
 * one `{ folders, documents }` body per organization; each load (one folders read
 * plus one documents read) asks `fetchIndex` once, so call counts read as loads.
 * Rows come from `fetchIndex`; the table id comes from the wrapped query mock.
 */
export const DOCUMENT_INDEX_READ = "test:document-index";

type Query = (table: string, options?: Record<string, unknown>, ...rest: unknown[]) => unknown;
type Body = { folders?: unknown; documents?: unknown } | null | undefined;
const INDEX_TABLES = new Set(["docs-document-folders", "docs-documents"]);

export function isIndexRead(table: string, options?: Record<string, unknown>) {
  return INDEX_TABLES.has(table) && options?.skip_count === true && options?.limit === 1000;
}

function page(table: string, organizationId: string, body: Body) {
  const items = table === "docs-document-folders" ? body?.folders : body?.documents;
  const rows = (Array.isArray(items) ? items : []).filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object");
  return {
    documents: rows.map(({ id, updated_at, ...data }) => ({ id, data: { organization_id: organizationId, ...data, source_updated_at: updated_at } })),
  };
}

export function withIndexReads(query: Query, fetchIndex: (organizationId: string) => unknown): Query {
  const loads = new Map<string, { body: Promise<Body>; served: Set<string> }>();
  return (table, options, ...rest) => {
    if (!isIndexRead(table, options)) return query(table, options, ...rest);
    const organizationId = String((options?.where as Record<string, unknown> | undefined)?.organization_id ?? "");
    let load = loads.get(organizationId);
    if (!load || load.served.has(table)) {
      load = { body: new Promise<Body>(resolve => resolve(fetchIndex(organizationId) as Body)), served: new Set() };
      loads.set(organizationId, load);
    }
    load.served.add(table);
    // The underlying mock still sees the read, so it decides the table id and counts reads.
    const read = Promise.resolve(query(table, options, ...rest)).catch(() => null) as Promise<{ table_id?: unknown } | null>;
    return Promise.all([load.body, read]).then(([body, result]) => ({ ...page(table, organizationId, body), table_id: result?.table_id }));
  };
}
