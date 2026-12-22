import { useRef, useState } from "react";
import { useRecordDrawer } from "./DetailDrawer";
import { ArrowUpRight, Box, ChevronDown, FileText, Globe, KeyRound, Link2Off, MapPin, ShieldCheck } from "lucide-react";
import { Link } from "react-router-dom";
import { catalogEntry } from "@/lib/catalog";
import { parseReference } from "@/lib/recordReferences";
import { useRecord, type Row } from "@/lib/useRecord";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";
import "./RecordChip.css";

export const recordIcons = { documents: FileText, locations: MapPin, "flexible-assets": Box, domains: Globe, "ssl-certificates": ShieldCheck, passwords: KeyRound };
const details = {
  documents: { owner: "Owner", status: "Status", version_label: "Version" },
  locations: { address_1: "Address", city: "City", region: "Region", postal_code: "Postal code" },
  "flexible-assets": { hostname: "Hostname", primary_ip: "IP address", manufacturer_name: "Manufacturer", model_name: "Model", serial_number: "Serial" },
  domains: { registrar_name: "Registrar", expires_on: "Expires" },
  "ssl-certificates": { host: "Host", issued_by: "Issuer", valid_until: "Valid until" },
  passwords: {},
};

type Props = { value: unknown; organizationId: string; target?: string; passive?: boolean };

export function RecordChip({ value, organizationId, target, passive }: Props) {
  const ref = parseReference(value);
  const [kind, subtype] = target?.split(":") ?? [];
  if (!value) return <>—</>;
  if (!ref || !organizationId || (kind && ref.kind !== kind)) return <Unavailable />;
  return <ResolvedChip key={`${organizationId}:${value}`} {...ref} organizationId={organizationId} subtype={subtype} passive={passive} />;
}

function Unavailable() {
  return <span className="docs-chip is-unavailable"><Link2Off size={13} />Record unavailable</span>;
}

function ResolvedChip({ kind, id, organizationId, subtype, passive }: NonNullable<ReturnType<typeof parseReference>> & {
  organizationId: string; subtype?: string; passive?: boolean;
}) {
  const openRecord = useRecordDrawer();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const entry = catalogEntry(kind);
  const { row, loading, error } = useRecord(entry.table, id, 0, true, organizationId);
  if (loading && !row) return <span className="docs-chip is-unavailable">Loading…</span>;
  if (error || !row || row.organization_id !== organizationId || row.id !== id || row.archived || row.is_enabled === false ||
      (subtype && row.flexible_asset_type_id !== subtype) || typeof row.name !== "string" || !row.name.trim()) return <Unavailable />;
  const Icon = recordIcons[kind];
  const label = <><Icon size={14} aria-hidden /><span>{row.name}</span></>;
  if (passive) return <span className="docs-chip">{label}</span>;
  const path = `/org/${encodeURIComponent(organizationId)}/${kind}/${encodeURIComponent(id)}`;
  const excerpt = open && kind === "documents" && typeof row.content === "string"
    ? documentExcerpt(row.content) : "";
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger asChild>
      <button ref={trigger} type="button" className="docs-chip" onClick={event => event.stopPropagation()}>{label}<ChevronDown size={12} aria-hidden /></button>
    </PopoverTrigger>
    <PopoverContent container={trigger.current?.closest("dialog")} aria-label={row.name} className="docs-record-preview" collisionPadding={12} sideOffset={7} onClick={event => event.stopPropagation()}>
      <div className="docs-record-heading">
        <span><Icon size={20} /></span>
        <div><small>{entry.singular}</small><strong>{row.name}</strong></div>
      </div>
      {excerpt && <p className="docs-record-excerpt">{excerpt}</p>}
      <RecordDetails row={row} fields={details[kind]} />
      <Link to={path} onClick={event => {
        if (!openRecord || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        setOpen(false);
        openRecord({ kind, id, orgId: organizationId, typeId: typeof row.flexible_asset_type_id === "string" ? row.flexible_asset_type_id : undefined });
      }}>{kind === "documents" ? "Expand document" : "Open record"} <ArrowUpRight size={15} /></Link>
    </PopoverContent>
  </Popover>;
}

function documentExcerpt(html: string) {
  const template = document.createElement("template");
  template.innerHTML = html;
  template.content.querySelectorAll("script, style, [data-docs-record]").forEach(node => node.remove());
  template.content.querySelectorAll("p, br, li, div, h1, h2, h3, h4").forEach(node => node.after(" "));
  const text = template.content.textContent?.replace(/\s+/g, " ").trim() ?? "";
  return text.length > 155 ? text.slice(0, 152).trimEnd() + "…" : text;
}

function RecordDetails({ row, fields }: { row: Row; fields: Record<string, string> }) {
  const values = Object.entries(fields).flatMap(([key, label]) => {
    const value = row[key] ?? (row.traits as Record<string, unknown> | undefined)?.[key];
    return typeof value === "string" && value.trim() && value !== "[REDACTED]" ? [{ label, value }] : [];
  });
  if (!values.length) return null;
  return <dl>{values.map(({ label, value }) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>;
}
