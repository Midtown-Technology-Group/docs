/**
 * The app's single read path to Bifrost tables and read-only workflows.
 *
 * Identical reads share one request while in flight and reuse the result for a
 * short window, so components that need the same rows (sidebar counts, folder
 * lists, asset types, the document index) never fetch them twice. Every write
 * through this module, every mutating workflow, and every live table event
 * drops the affected entries, so a later read always returns fresh data.
 */
import { useMemo, useRef } from "react";
import { tables as sdk, useWorkflowMutation as useSdkWorkflowMutation } from "bifrost";

const FRESH_MS = 30_000;

type Entry = { group: string; at: number; promise: Promise<unknown>; value?: unknown; settled: boolean };
const entries = new Map<string, Entry>();
const tableIds = new Map<string, string>(); // table UUID -> table name, learned from responses

/** Workflows that only read. Their results are cached and invalidated with these tables. */
const READ_WORKFLOWS: Record<string, string[]> = {
  "functions/catalog.py::docs_list_organizations": [],
  "functions/access.py::docs_my_access": ["docs-type-grants"],
  "functions/integration_sources.py::docs_integration_source_branding": [],
};
/** Workflows that neither read shareable data nor change it. */
const SIDE_EFFECT_FREE = new Set([
  "functions/secrets.py::docs_reveal_secret",
  "functions/access.py::docs_access_overview",
  "functions/export_recovery.py::docs_export_recovery_status",
  "functions/exports.py::docs_export_list",
  "functions/exports.py::docs_export_download",
  "functions/exports.py::docs_runbook_list",
  "functions/exports.py::docs_runbook_download",
  "functions/upgrade.py::docs_upgrade_status",
  "functions/navigation.py::docs_navigation",
]);

function settle<T>(run: () => T | Promise<T>): Promise<T> {
  try { return Promise.resolve(run()); } catch (error) { return Promise.reject(error); }
}

function remember(group: string, key: string, run: () => unknown): Promise<unknown> {
  const hit = entries.get(key);
  if (hit && (!hit.settled || Date.now() - hit.at < FRESH_MS)) return hit.promise;
  const entry: Entry = { group, at: Date.now(), promise: Promise.resolve(), settled: false };
  entry.promise = settle(run).then(
    (value) => {
      entry.value = value; entry.settled = true; entry.at = Date.now();
      const tableId = (value as { table_id?: unknown } | null)?.table_id;
      if (typeof tableId === "string" && !group.startsWith("wf:")) tableIds.set(tableId, group);
      return value;
    },
    (error) => { if (entries.get(key) === entry) entries.delete(key); throw error; },
  );
  entries.set(key, entry);
  return entry.promise;
}

/** Drop cached reads of a table (and read workflows that depend on it). */
export function invalidateTable(table: string) {
  const resolved = tableIds.get(table) ?? table;
  const dependents = Object.entries(READ_WORKFLOWS).filter(([, deps]) => deps.includes(resolved)).map(([ref]) => `wf:${ref}`);
  for (const [key, entry] of entries) if (entry.group === resolved || dependents.includes(entry.group)) entries.delete(key);
}

/** Drop cached results of one read workflow, e.g. before an explicit retry. */
export function invalidateWorkflow(ref: string) {
  for (const [key, entry] of entries) if (entry.group === `wf:${ref}`) entries.delete(key);
}

/** Drop every cached read: explicit refreshes and writes made by workflows. */
export function clearDataCache() { entries.clear(); }

const readKey = (op: string, args: unknown[]) => `${op}:${JSON.stringify(args)}`;

type Sdk = typeof sdk;
type Args<K extends keyof Sdk> = Sdk[K] extends (...args: infer A) => unknown ? A : never;
// Arguments are forwarded exactly as given; the SDK is resolved on use, not at import.
const overrides: Partial<Sdk> = {
  query: ((...args: Args<"query">) => remember(args[0], readKey("query", args), () => sdk.query(...args))) as Sdk["query"],
  get: ((...args: Args<"get">) => remember(args[0], readKey("get", args), () => sdk.get(...args))) as Sdk["get"],
  insert: ((...args: Args<"insert">) => settle(() => sdk.insert(...args)).finally(() => invalidateTable(args[0]))) as Sdk["insert"],
  update: ((...args: Args<"update">) => settle(() => sdk.update(...args)).finally(() => invalidateTable(args[0]))) as Sdk["update"],
  upsert: ((...args: Args<"upsert">) => settle(() => sdk.upsert(...args)).finally(() => invalidateTable(args[0]))) as Sdk["upsert"],
  delete: ((...args: Args<"delete">) => settle(() => sdk.delete(...args)).finally(() => invalidateTable(args[0]))) as Sdk["delete"],
};
/** Same surface as the SDK `tables`; reads are shared and writes invalidate. */
export const tables = new Proxy({} as Sdk, {
  get(_target, prop) {
    if (prop in overrides) return overrides[prop as keyof Sdk];
    const value = Reflect.get(sdk, prop);
    return typeof value === "function" ? value.bind(sdk) : value;
  },
});

/** The settled result of a read workflow, if one is cached and fresh. */
export function peekWorkflow<T>(ref: string, params: Record<string, unknown>): T | undefined {
  const entry = entries.get(readKey(`wf:${ref}`, [params]));
  return entry?.settled && Date.now() - entry.at < FRESH_MS ? entry.value as T : undefined;
}

/**
 * Drop-in for the SDK hook. Read workflows share cached results; any other
 * workflow may have written rows, so its success clears every cached read.
 */
export function useWorkflowMutation<TData = unknown>(ref: string): ReturnType<typeof useSdkWorkflowMutation<TData>> {
  const workflow = useSdkWorkflowMutation<TData>(ref);
  const sdkMutate = workflow.mutate;
  const mutate = useMemo(() => {
    if (ref in READ_WORKFLOWS) return (params: Record<string, unknown> = {}) => remember(`wf:${ref}`, readKey(`wf:${ref}`, [params]), () => sdkMutate(params)) as Promise<TData>;
    if (SIDE_EFFECT_FREE.has(ref)) return sdkMutate;
    return async (params?: Record<string, unknown>) => { try { return await sdkMutate(params); } finally { clearDataCache(); } };
  }, [ref, sdkMutate]);
  return { ...workflow, mutate };
}

/**
 * An explicit refresh (a bumped refresh key after a save, discard or retry) must
 * reach the server. Call before the hook's fetch effect; the first render is free.
 */
export function useFreshOnRefresh(table: string, refreshKey: number) {
  const last = useRef(refreshKey);
  if (last.current !== refreshKey) { last.current = refreshKey; invalidateTable(table); }
}
