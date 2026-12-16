import { useEffect, useState } from "react";
import { tables, useFreshOnRefresh } from "./data";
import { useTableInvalidation } from "./table-realtime";

export type Row = Record<string, unknown> & { id: string };
export type TableDocument = { id: string; data?: Record<string, unknown>; created_at?: string; updated_at?: string };
export function flatten(document: TableDocument | null): Row | null { return document ? { ...(document.data ?? {}), id: document.id, created_at: document.created_at, updated_at: document.updated_at } : null; }

export function useRecord(table: string, id: string | undefined, refreshKey = 0, realtimeEnabled = true, organizationId?: string) {
  const [state, setState] = useState<{ row: Row | null; loading: boolean; error: Error | null }>({ row: null, loading: true, error: null });
  const [tableId, setTableId] = useState<string | null>(null);
  const [tableScope, setTableScope] = useState("");
  const [realtimeRefresh, setRealtimeRefresh] = useState(0);
  const scope = `${table}:${id ?? ""}:${organizationId ?? ""}`;
  useFreshOnRefresh(table, refreshKey);
  useEffect(() => { setTableId(null); setTableScope(""); setState({ row: null, loading: Boolean(id), error: id ? null : new Error("A record ID is required.") }); }, [scope, id]);
  useEffect(() => {
    let active = true;
    if (!id) return () => { active = false; };
    setState((current) => ({ ...current, loading: true, error: null }));
    tables.get(table, id, organizationId || undefined).then((result: (TableDocument & { table_id?: string }) | null) => { if (active) { const row = flatten(result); setTableId(typeof result?.table_id === "string" ? result.table_id : null); setTableScope(scope); setState({ row, loading: false, error: null }); } }).catch((error: unknown) => { if (active) { setTableId(null); setTableScope(""); setState({ row: null, loading: false, error: error instanceof Error ? error : new Error(String(error)) }); } });
    return () => { active = false; };
  }, [id, organizationId, refreshKey, realtimeRefresh, table, scope]);
  const rowOrganizationId = typeof state.row?.organization_id === "string" ? state.row.organization_id : null;
  useTableInvalidation(realtimeEnabled && tableScope === scope ? tableId : null, organizationId || rowOrganizationId, () => setRealtimeRefresh((value) => value + 1), () => { setTableId(null); setTableScope(""); setState({ row: null, loading: false, error: null }); });
  return state;
}
