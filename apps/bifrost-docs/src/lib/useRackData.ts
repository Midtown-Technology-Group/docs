import { useEffect, useMemo, useRef, useState } from "react";
import { tables } from "./data";
import { queryAllPages, type TableDocument, type TableQuery } from "./table-query";
import { useTableInvalidations } from "./table-realtime";
import type { Cable, HardwareType, Rack, RackDevice } from "./racks";

const query: TableQuery = (table, options) => tables.query(table, options) as ReturnType<TableQuery>;
const flat = <T,>(rows: TableDocument[]) => rows.map(row => ({ ...row.data, id: row.id }) as T);
export type RackLocation = { id: string; name: string };
export type RackData = { racks: Rack[]; devices: RackDevice[]; cables: Cable[]; hardware: HardwareType[]; locations: RackLocation[] };
const EMPTY: RackData = { racks: [], devices: [], cables: [], hardware: [], locations: [] };

/**
 * One organization's racks, equipment and cables, kept current by table events.
 * An empty organization reads the racks and equipment of every organization the viewer can see.
 */
export function useRackData(organizationId: string, enabled = true) {
  const scope = enabled ? `org:${organizationId}` : "";
  const [state, setState] = useState<{ scope: string; data: RackData; error: string; tableIds: string[] }>({ scope: "", data: EMPTY, error: "", tableIds: [] });
  const [refresh, setRefresh] = useState(0);
  const waiting = useRef<Array<() => void>>([]);
  useEffect(() => {
    if (!scope) return;
    let active = true;
    const tableIds = new Set<string>();
    const read = (table: string, scoped = true) => queryAllPages(query, table, {
      ...(scoped && organizationId ? { where: { organization_id: organizationId } } : {}), order_by: "name", order_dir: "asc",
    }, { pageSize: 500, isCurrent: () => active, onTableResolved: id => tableIds.add(id) });
    const none = Promise.resolve([] as TableDocument[]);
    Promise.all([
      read("docs-racks"), read("docs-rack-devices"),
      organizationId ? read("docs-rack-cables") : none, organizationId ? read("docs-rack-device-types", false) : none, read("docs-locations"),
    ]).then(([racks, devices, cables, hardware, locations]) => {
      if (!active || !racks || !devices || !cables || !hardware || !locations) return;
      setState({
        scope, error: "", tableIds: [...tableIds],
        data: { racks: flat(racks), devices: flat(devices), cables: flat(cables), hardware: flat(hardware), locations: flat(locations) },
      });
    }).catch((failure: unknown) => {
      if (active) setState(current => ({ ...(current.scope === scope ? current : { data: EMPTY, tableIds: [] }), scope, error: failure instanceof Error ? failure.message : String(failure) }));
    }).finally(() => { if (active) waiting.current.splice(0).forEach(done => done()); });
    return () => { active = false; };
  }, [scope, organizationId, refresh]);
  const current = state.scope === scope && scope !== "";
  const reload = () => new Promise<void>(done => { waiting.current.push(done); setRefresh(value => value + 1); });
  useTableInvalidations(current ? state.tableIds : [], organizationId || null, () => setRefresh(value => value + 1), undefined, 250, 1000);
  return useMemo(() => ({ ...(current ? state.data : EMPTY), loading: enabled && !current, error: current ? state.error : "", reload }), [state, current, enabled]);
}
