import { createContext, useContext, useState, type ReactNode } from "react";
import { ArrowLeft, ExternalLink } from "lucide-react";
import { Link, useLocation } from "react-router-dom";
import { catalogEntry, type CatalogKind } from "@/lib/catalog";
import { BfDialog } from "./bifrost/BfDialog";
import { useDocsOrganizations } from "./layout/useDocsOrganizations";
import "./DetailDrawer.css";

export type RecordTarget = { kind: CatalogKind; id: string; orgId?: string; typeId?: string };
type OpenRecord = (record: RecordTarget) => void;
const DrawerContext = createContext<OpenRecord | null>(null);
export const useRecordDrawer = () => useContext(DrawerContext);

export function recordPath(kind: CatalogKind, id: string, organizationId = "", assetTypeId = "") {
  const base = organizationId ? `/org/${encodeURIComponent(organizationId)}` : "";
  const segment = organizationId && kind === "flexible-assets" && assetTypeId ? `assets/${encodeURIComponent(assetTypeId)}` : kind;
  return `${base}/${segment}/${encodeURIComponent(id)}`;
}

export function RecordDrawers({ children, render }: {
  children: ReactNode;
  render: (target: RecordTarget, close: () => void) => ReactNode;
}) {
  const { key } = useLocation();
  const { viewerId, organizationId } = useDocsOrganizations();
  const scope = JSON.stringify([key, viewerId, organizationId]);
  const [history, setHistory] = useState<{ scope: string; records: RecordTarget[] }>({ scope, records: [] });
  if (history.scope !== scope) setHistory({ scope, records: [] });
  const records = history.records;
  function open(target: RecordTarget) {
    const index = records.findIndex(item => item.kind === target.kind && item.id === target.id);
    setHistory({ scope, records: index < 0 ? [...records, target] : records.slice(0, index + 1) });
  }
  function close() { setHistory({ scope, records: [] }); }
  function back() { setHistory({ scope, records: records.slice(0, -1) }); }
  return <DrawerContext.Provider value={open}>
    {children}
    {records.map((target, index) => {
      const { kind, id, orgId, typeId } = target;
      const path = recordPath(kind, id, orgId, typeId);
      const previous = records[index - 1];
      return <BfDialog key={path} open drawer title={catalogEntry(kind).singular} onOpenChange={next => {
        if (!next) back();
      }} headerActions={<>
        {previous && <button type="button" onClick={back} aria-label="Back to previous record" title="Back to previous record"><ArrowLeft size={17} /></button>}
        <Link to={path} target="_blank" rel="noopener noreferrer" title="Open in new tab" aria-label="Open in new tab"><ExternalLink size={16} /></Link>
      </>} onDismiss={close}>
        {render(target, back)}
      </BfDialog>;
    })}
  </DrawerContext.Provider>;
}
