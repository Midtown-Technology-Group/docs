import { lowerLabel } from "../../lib/catalog";
import { useEffect, useState, type ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { Link } from "react-router-dom";
import { Check, ChevronRight, Copy, ExternalLink } from "lucide-react";
import { useWideLayout } from "@/components/wiki/DocumentReader";
import { stableId } from "@/lib/stable-id";
import "./RecordSheet.css";

export type PropertyRow = { label: string; value: unknown; copy?: boolean; href?: string | null; mono?: boolean; wide?: boolean; /** Long-form value: label above, content full width below. Implies wide. */ stacked?: boolean };

const isBlank = (value: unknown): boolean => value === null || value === undefined || (typeof value === "string" && !value.trim()) || (Array.isArray(value) && !value.length)
  // IT Glue tag traits with nothing linked: `{type, values: []}`.
  || (typeof value === "object" && !Array.isArray(value) && !("$$typeof" in (value as object)) && "values" in (value as object) && isBlank((value as { values?: unknown }).values));

export function CopyButton({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => { if (!copied) return; const timer = window.setTimeout(() => setCopied(false), 1500); return () => window.clearTimeout(timer); }, [copied]);
  return <button type="button" className={`record-copy${copied ? " is-copied" : ""}`} aria-label={copied ? `${label} copied` : `Copy ${label}`} title={copied ? "Copied" : "Copy"}
    onClick={async () => { try { await navigator.clipboard.writeText(value); setCopied(true); } catch { /* clipboard unavailable */ } }}>
    {copied ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
  </button>;
}

export function safeHref(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (/^[a-z0-9.-]+\.[a-z]{2,}(\/\S*)?$/i.test(trimmed)) return `https://${trimmed}`;
  return null;
}

function renderValue(row: PropertyRow): ReactNode {
  if (isBlank(row.value)) return <span className="record-prop__empty">Not set</span>;
  if (typeof row.value === "object" && row.value !== null && !Array.isArray(row.value) && "$$typeof" in (row.value as object)) return row.value as ReactNode;
  const text = Array.isArray(row.value) ? row.value.join(", ") : String(row.value);
  const href = row.href === undefined ? null : row.href;
  if (href) return <a className="record-prop__link" href={href} target="_blank" rel="noopener noreferrer">{text}<ExternalLink size={12} aria-hidden="true" /></a>;
  return <span className={row.mono ? "record-prop__mono" : undefined}>{text}</span>;
}

/** Empty fields are hidden, as in IT Glue; a section with nothing to show is omitted. */
export function PropertySection({ title, icon: Icon, titleIcon, rows, children }: { title: string; icon?: LucideIcon; titleIcon?: ReactNode; rows?: PropertyRow[]; children?: ReactNode }) {
  const visible = (rows ?? []).filter(row => !isBlank(row.value));
  if (!visible.length && !children) return null;
  return <section className="record-section" aria-label={title}>
    <h2 className="record-section__title">{titleIcon ?? (Icon && <Icon size={15} aria-hidden={true} />)}{title}</h2>
    {visible.length > 0 && <dl className="record-props">{visible.map(row => <div key={row.label} className={`record-prop${row.wide || row.stacked ? " is-wide" : ""}${row.stacked ? " is-stacked" : ""}`}>
      <dt>{row.label}{row.copy && !isBlank(row.value) && typeof row.value !== "object" ? <CopyButton value={String(row.value)} label={lowerLabel(row.label)} /> : null}</dt>
      <dd>{renderValue(row)}</dd>
    </div>)}</dl>}
    {children}
  </section>;
}

const traitKinds: Record<string, { resource: string; route: string }> = {
  configurations: { resource: "configurations", route: "configurations" },
  passwords: { resource: "passwords", route: "passwords" },
  locations: { resource: "locations", route: "locations" },
  domains: { resource: "domains", route: "domains" },
  sslcertificates: { resource: "ssl_certificates", route: "ssl-certificates" },
  documents: { resource: "documents", route: "documents" },
  flexibleassets: { resource: "flexible_assets", route: "flexible-assets" },
};

/** IT Glue tag traits (`{type, values:[{id,name}]}`) become links to their migrated Bifrost records. */
export function LinkedTraitValue({ value, organizationId }: { value: { type?: unknown; values?: unknown }; organizationId: string }) {
  const kind = traitKinds[String(value.type ?? "").toLowerCase().replace(/[^a-z]/g, "")];
  const items = Array.isArray(value.values) ? value.values.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object") : [];
  const [resolved, setIds] = useState<{ key: string; ids: Record<string, string> }>({ key: "", ids: {} });
  const resolveKey = `${organizationId}:${kind?.resource ?? ""}`;
  const ids = resolved.key === resolveKey ? resolved.ids : {};
  useEffect(() => {
    if (!kind || !organizationId || !crypto?.subtle) return;
    let active = true;
    Promise.all(items.map(async item => [String(item.id), await stableId(organizationId, kind.resource, String(item.id))] as const))
      .then(pairs => { if (active) setIds({ key: resolveKey, ids: Object.fromEntries(pairs) }); }).catch(() => undefined);
    return () => { active = false; };
  }, [kind?.resource, organizationId, JSON.stringify(items.map(item => item.id))]);
  if (!items.length) return <span className="record-prop__empty">Not set</span>;
  const label = (item: Record<string, unknown>) => String(item.name ?? [item["first-name"], item["last-name"]].filter(Boolean).join(" ") ?? item.id);
  return <span className="record-chips">{items.map(item => {
    const id = ids[String(item.id)];
    return kind && id ? <Link key={String(item.id)} className="record-chip is-link" to={`/org/${encodeURIComponent(organizationId)}/${kind.route}/${encodeURIComponent(id)}`}>{label(item)}</Link>
      : <span key={String(item.id)} className="record-chip">{label(item)}</span>;
  })}</span>;
}

export function RecordCrumbs({ items }: { items: Array<{ label: string; to?: string }> }) {
  return <nav className="wiki-crumbs" aria-label="Breadcrumb"><ol>{items.map((item, index) => <li key={`${item.label}-${index}`}>
    {index > 0 && <ChevronRight size={13} aria-hidden="true" />}
    {item.to ? <Link to={item.to}>{item.label}</Link> : <span className="wiki-crumbs__current" aria-current="page">{item.label}</span>}
  </li>)}</ol></nav>;
}

export function RecordLayout({ topbar, header, notices, children, supporting }: { topbar: ReactNode; header: ReactNode; notices?: ReactNode; children: ReactNode; supporting: ReactNode }) {
  const { ref, wide } = useWideLayout(900);
  return <div ref={ref} className={`record-sheet${wide ? " is-wide" : ""}`}>
    <div className="wiki-doc__topbar">{topbar}</div>
    <header className="record-sheet__header">{header}</header>
    {notices}
    <div className="record-sheet__grid">
      <div key="main" className="record-sheet__main">{children}</div>
      <aside key="supporting" className="wiki-doc__support record-sheet__rail" aria-label="Record details">{supporting}</aside>
    </div>
  </div>;
}
