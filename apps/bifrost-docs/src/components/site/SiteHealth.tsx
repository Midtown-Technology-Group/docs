import { useRecordDrawer } from "../DetailDrawer";
import { IntegrationIcon, useIntegrationBranding } from "../IntegrationBrand";
import { useEffect, useMemo, useState, type MouseEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { AlertTriangle, ArrowRight, CheckCircle2, CircleDashed, Clock3, ExternalLink, Globe, History, Loader2, Network, OctagonAlert, RefreshCw, Search, ShieldCheck, ShieldAlert } from "lucide-react";
import { invalidateTable, useWorkflowMutation } from "@/lib/data";
import { BfAlert } from "@/components/bifrost/BfAlert";
import { BfButton } from "@/components/bifrost/BfButton";
import { Skeleton } from "@/components/ui/skeleton";
import {
  ago, CERT_LEVELS, compareChecks, daysPhrase, daysUntil, expiryLevel, isStale, REGISTRATION_LEVELS, shortDate, SITE_CHECK_NOW, SITE_CHECKS_TABLE,
  signals, STATUS_LABEL, useDashTiles, useDnsChanges, useSiteCheck, useSiteChecks, WEB_LABEL, webLevel,
  type DashTile, type HealthStatus, type SiteCheck, type SiteTypeKey,
} from "@/lib/siteHealth";
import { sanitizeTileHtml } from "@/lib/tileHtml";
import "./SiteHealth.css";

const STATUS_ICON = { ok: CheckCircle2, warning: AlertTriangle, critical: OctagonAlert, unknown: CircleDashed } as const;

export function HealthBadge({ status, label }: { status: HealthStatus; label?: string }) {
  const Icon = STATUS_ICON[status];
  return <span className="sh-badge" data-status={status}><Icon size={13} aria-hidden="true" />{label ?? STATUS_LABEL[status]}</span>;
}

export function Signals({ check, compact = false }: { check: SiteCheck; compact?: boolean }) {
  return <span className={`sh-signals${compact ? " sh-signals--compact" : ""}`}>
    {signals(check).map((signal) => <span key={signal.key} className="sh-signal" data-status={signal.status} title={signal.detail}>
      <span className="sh-signal__label">{signal.label}</span><span className="sh-signal__value">{signal.value}</span>
    </span>)}
  </span>;
}

function hostLabel(check: SiteCheck) {
  if (!check.host) return null;
  return check.port && check.port !== 443 ? `${check.host}:${check.port}` : check.host;
}

function SiteCard({ check, href, organizationName }: { check: SiteCheck; href: string; organizationName?: string }) {
  const openRecord = useRecordDrawer();
  const domain = check.type_key === "domains";
  const title = check.target_name || check.host || "Unnamed";
  const sub = domain ? (check.web_title || hostLabel(check)) : (hostLabel(check) ?? "No hostname");
  return <Link to={href} onClick={event => {
    if (!openRecord || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    event.preventDefault();
    openRecord({ kind: domain ? "domains" : "ssl-certificates", id: check.target_id, orgId: check.organization_id });
  }} className="sh-card" data-status={check.status} title={check.status === "ok" ? undefined : check.summary}>
    <span className="sh-card__names">
      <span className="sh-card__name">{title}</span>
      <span className="sh-card__sub">{[organizationName, sub].filter(Boolean).join(" · ") || "\u00a0"}</span>
    </span>
    <Signals check={check} />
  </Link>;
}

type Filter = "attention" | "all" | "ok" | "unknown";

/** Card overview of every domain or certificate check, most urgent first. */
export function SiteHealthBoard({ typeKey, organizationId, search, hrefFor, organizationNames }: {
  typeKey: SiteTypeKey; organizationId: string; search: string; hrefFor: (check: SiteCheck) => string; organizationNames?: Map<string, string>;
}) {
  const { data, loading, error } = useSiteChecks(typeKey, organizationId);
  const [filter, setFilter] = useState<Filter>("attention");
  const counts = useMemo(() => ({
    attention: data.filter((check) => check.status === "critical" || check.status === "warning").length,
    ok: data.filter((check) => check.status === "ok").length,
    unknown: data.filter((check) => check.status === "unknown").length,
  }), [data]);
  const effectiveFilter: Filter = filter === "attention" && !counts.attention ? "all" : filter;
  const visible = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return data
      .filter((check) => effectiveFilter === "all" || (effectiveFilter === "attention" ? check.status === "critical" || check.status === "warning" : check.status === effectiveFilter))
      .filter((check) => !needle || [check.target_name, check.host, check.web_title, check.registrar, check.cert_issuer].some((value) => String(value ?? "").toLowerCase().includes(needle)))
      .sort(compareChecks);
  }, [data, effectiveFilter, search]);
  const noun = typeKey === "domains" ? "domains" : "certificates";
  if (loading) return <div className="sh-board"><div className="sh-grid">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-44" />)}</div></div>;
  if (error) return <BfAlert tone="danger" title="Health checks could not load">{error}</BfAlert>;
  if (!data.length) return <div className="sh-empty"><CircleDashed size={20} aria-hidden="true" /><p>No live checks yet. {noun === "domains" ? "Domains" : "Certificates"} are checked every morning; new records appear after the next run.</p></div>;
  const lastRun = data.reduce((latest, check) => (check.checked_at && check.checked_at > latest ? check.checked_at : latest), "");
  const segments: Array<{ key: Filter; label: string; count: number; status?: HealthStatus }> = [
    { key: "all", label: "All", count: data.length },
    { key: "attention", label: "Needs attention", count: counts.attention, status: counts.attention ? "warning" : undefined },
    { key: "ok", label: "Healthy", count: counts.ok },
    { key: "unknown", label: "Not checkable", count: counts.unknown },
  ];
  return <div className="sh-board">
    <div className="sh-summary" role="group" aria-label="Filter by health">
      {segments.map((segment) => <button key={segment.key} type="button" className="sh-chip" data-status={segment.status} aria-pressed={effectiveFilter === segment.key} onClick={() => setFilter(segment.key)}>
        {segment.label}<span className="sh-chip__count">{segment.count.toLocaleString()}</span>
      </button>)}
      <span className="sh-summary__meta"><Clock3 size={13} aria-hidden="true" />Checked {ago(lastRun)}</span>
    </div>
    {visible.length ? <div className="sh-grid">{visible.map((check) => <SiteCard key={check.id} check={check} href={hrefFor(check)} organizationName={organizationId ? undefined : organizationNames?.get(check.organization_id)} />)}</div>
      : <div className="sh-empty"><Search size={18} aria-hidden="true" /><p>No {noun} match this filter.</p></div>}
  </div>;
}

function Row({ label, children, mono = false }: { label: string; children: React.ReactNode; mono?: boolean }) {
  if (children === null || children === undefined || children === "" || children === false) return null;
  return <div className="sh-row"><dt>{label}</dt><dd className={mono ? "sh-mono" : undefined}>{children}</dd></div>;
}

function Section({ title, icon: Icon, status, children }: { title: string; icon: typeof Globe; status?: HealthStatus; children: React.ReactNode }) {
  return <section className="sh-section" data-status={status}>
    <header><Icon size={15} aria-hidden="true" /><h3>{title}</h3>{status && status !== "ok" ? <HealthBadge status={status} label={status === "unknown" ? "Unknown" : undefined} /> : null}</header>
    <dl>{children}</dl>
  </section>;
}

function safeHttpUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try { const url = new URL(value); return url.protocol === "https:" || url.protocol === "http:" ? url.href : null; } catch { return null; }
}

const DNS_ORDER = ["A", "AAAA", "MX", "NS", "TXT", "DMARC", "CAA"];

/** Live status, detail and DNS history for one domain or certificate record. */
export function SiteHealthPanel({ typeKey, targetId, organizationId, canCheck }: { typeKey: SiteTypeKey; targetId: string; organizationId: string; canCheck: boolean }) {
  const [refresh, setRefresh] = useState(0);
  const { data: check, loading, error } = useSiteCheck(targetId, organizationId, refresh);
  const changes = useDnsChanges(typeKey === "domains" ? targetId : null, organizationId, refresh);
  const checkNow = useWorkflowMutation<SiteCheck>(SITE_CHECK_NOW);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  async function runCheck() {
    setBusy(true); setFailure("");
    try { await checkNow.mutate({ type_key: typeKey, target_id: targetId }); invalidateTable(SITE_CHECKS_TABLE); setRefresh((value) => value + 1); }
    catch (cause) { setFailure(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBusy(false); }
  }
  const action = canCheck ? <BfButton variant="secondary" icon={busy ? <Loader2 size={14} className="spin" /> : <RefreshCw size={14} />} disabled={busy} onClick={() => void runCheck()}>{busy ? "Checking…" : "Check now"}</BfButton> : null;
  if (loading && !check) return <div className="sh-panel"><Skeleton className="h-24" /></div>;
  if (error) return <BfAlert tone="danger" title="Live status could not load">{error}</BfAlert>;
  if (!check) return <div className="sh-panel"><div className="sh-hero" data-status="unknown"><CircleDashed size={22} aria-hidden="true" /><div><strong>Not checked yet</strong><p>Live checks run every morning.{canCheck ? " Check it now to see its status." : ""}</p></div>{action}</div>{failure && <BfAlert tone="danger" title="Check failed">{failure}</BfAlert>}</div>;
  const tls = check.tls ?? null;
  const registration = check.registration ?? null;
  const web = check.web ?? null;
  const certDays = daysUntil(check.cert_expires_at);
  const regDays = daysUntil(check.registration_expires_at);
  const HeroIcon = STATUS_ICON[check.status];
  const finalUrl = safeHttpUrl(check.web_final_url);
  const dnsTypes = DNS_ORDER.filter((type) => (check.dns?.[type] ?? []).length);
  return <div className="sh-panel">
    <div className="sh-hero" data-status={check.status}>
      <HeroIcon size={20} aria-hidden="true" />
      <div><strong>{STATUS_LABEL[check.status]}</strong><p>Checked {ago(check.checked_at)}{check.host ? <> · <span className="sh-mono">{hostLabel(check)}</span></> : null}</p></div>
      <Signals check={check} />
      {action}
    </div>
    {failure && <BfAlert tone="danger" title="Check failed">{failure}</BfAlert>}
    <div className="sh-sections">
      <Section title="Certificate" icon={check.cert_trusted === false ? ShieldAlert : ShieldCheck} status={tls?.reachable ? (check.cert_trusted === false || tls.hostname_match === false ? "warning" : expiryLevel(certDays, ...CERT_LEVELS)) : check.cert_expires_at ? expiryLevel(certDays, ...CERT_LEVELS) : "unknown"}>
        {tls?.reachable ? <>
          <Row label="Expires">{shortDate(check.cert_expires_at)} <span className="sh-dim">({daysPhrase(certDays)})</span></Row>
          <Row label="Issuer">{[tls.issuer, tls.issuer_cn && tls.issuer_cn !== tls.issuer ? tls.issuer_cn : null].filter(Boolean).join(" · ")}</Row>
          <Row label="Trusted">{tls.trusted ? "Yes" : `No — ${tls.trust_error ?? "verification failed"}`}</Row>
          <Row label="Covers host">{tls.hostname_match ? "Yes" : "No"}</Row>
          <Row label="Names" mono>{tls.sans?.length ? tls.sans.slice(0, 6).join(", ") + (tls.sans.length > 6 ? ` +${tls.sans.length - 6} more` : "") : null}</Row>
          <Row label="Valid from">{shortDate(tls.not_before)}</Row>
        </> : <>
          <Row label="Live check">{tls?.error ?? (check.host ? "Not checked" : "No hostname to check")}</Row>
          <Row label="Recorded expiry">{check.cert_expires_at ? <>{shortDate(check.cert_expires_at)} <span className="sh-dim">({daysPhrase(certDays)})</span></> : null}</Row>
        </>}
      </Section>
      {typeKey === "domains" ? <Section title="Registration" icon={Globe} status={registration?.registered === false ? "warning" : registration?.verified ? expiryLevel(regDays, ...REGISTRATION_LEVELS) : "unknown"}>
        {registration?.registered === false ? <Row label="Status">Not registered. Archive this record if the domain is no longer used.</Row> : <>
          <Row label="Expires">{check.registration_expires_at ? <>{shortDate(check.registration_expires_at)} <span className="sh-dim">({daysPhrase(regDays)})</span></> : registration?.error ?? null}</Row>
          <Row label="Registrar">{check.registrar}</Row>
          <Row label="Registered as" mono>{registration?.registered_domain}</Row>
          <Row label="Name servers" mono>{check.nameservers?.length ? check.nameservers.join(", ") : null}</Row>
          <Row label="Registered">{registration?.registered_at ? shortDate(registration.registered_at) : null}</Row>
        </>}
      </Section> : null}
      {typeKey === "domains" ? <Section title="Website" icon={Network} status={webLevel(check.web_state)}>
        <Row label="Status">{WEB_LABEL[check.web_state ?? "no_site"]}{check.web_status ? <span className="sh-dim"> · HTTP {check.web_status}</span> : null}</Row>
        <Row label="Title">{check.web_title}</Row>
        <Row label="Lands on">{finalUrl ? <a className="sh-link" href={finalUrl} target="_blank" rel="noopener noreferrer">{finalUrl.replace(/^https?:\/\//, "").replace(/\/$/, "")}<ExternalLink size={12} aria-hidden="true" /></a> : null}</Row>
        <Row label="Response">{web?.ms ? `${web.ms.toLocaleString()} ms${web.redirects ? ` · ${web.redirects} redirect${web.redirects === 1 ? "" : "s"}` : ""}` : web?.detail ?? null}</Row>
        <Row label="Server">{web?.server}</Row>
      </Section> : null}
    </div>
    {typeKey === "domains" && dnsTypes.length ? <section className="sh-dns" aria-label="DNS records">
      <header><Network size={15} aria-hidden="true" /><h3>DNS records</h3></header>
      <dl>{dnsTypes.map((type) => <div key={type} className="sh-dns__row"><dt>{type === "DMARC" ? "DMARC" : type}</dt><dd>{(check.dns?.[type] ?? []).map((value) => <code key={value}>{value}</code>)}</dd></div>)}</dl>
    </section> : null}
    {typeKey === "domains" ? <section className="sh-history" aria-label="DNS change history">
      <header><History size={15} aria-hidden="true" /><h3>DNS changes</h3></header>
      {changes.data.length ? <ol>{changes.data.map((change) => <li key={change.id}>
        <time dateTime={change.detected_at}>{shortDate(change.detected_at)}</time>
        <div>{change.changes.map((item) => <p key={item.record_type}><strong>{item.record_type}</strong>{item.added.map((value) => <code key={`+${value}`} className="sh-added">+ {value}</code>)}{item.removed.map((value) => <code key={`-${value}`} className="sh-removed">− {value}</code>)}</p>)}</div>
      </li>)}</ol> : <p className="sh-dim">{changes.loading ? "Loading…" : "No changes recorded since monitoring began."}</p>}
    </section> : null}
  </div>;
}

/** Status tiles any workflow can publish for an organization (docs-dash-tiles). */
/** Sanitized author HTML for a tile. App-path links navigate inside the app. */
function TileHtml({ html }: { html: string }) {
  const navigate = useNavigate();
  const [clean, setClean] = useState("");
  useEffect(() => {
    let active = true;
    import("dompurify").then((module) => { if (active) setClean(sanitizeTileHtml(module.default, html)); }).catch(() => { if (active) setClean(""); });
    return () => { active = false; };
  }, [html]);
  const onClick = (event: MouseEvent<HTMLDivElement>) => {
    const href = (event.target as HTMLElement).closest("a")?.getAttribute("href") ?? "";
    if (href.startsWith("/") && !event.metaKey && !event.ctrlKey && !event.shiftKey) { event.preventDefault(); navigate(href); }
  };
  if (!clean) return null;
  return <div className="sh-tile__html" onClick={onClick} dangerouslySetInnerHTML={{ __html: clean }} />;
}

export function DashTiles({ organizationId }: { organizationId: string }) {
  const { data, loading } = useDashTiles(organizationId);
  const { brands } = useIntegrationBranding(data.map((tile) => tile.source_key.split(".")[0]));
  if (loading || !data.length) return null;
  return <section className="sh-tiles" aria-label="Status">
    {data.map((tile: DashTile) => {
      const stale = isStale(tile);
      const status: HealthStatus = stale ? "unknown" : tile.status;
      const Icon = STATUS_ICON[status];
      const internal = Boolean(tile.link?.startsWith("/"));
      const external = Boolean(tile.link?.startsWith("https://"));
      const brand = brands[tile.source_key.split(".")[0]];
      const top = <>{brand?.icon ? <IntegrationIcon icon={brand.icon} size={18} className="sh-tile__brand" /> : null}<span className="sh-tile__title">{tile.title}</span><Icon size={16} aria-hidden="true" />{tile.link ? (external ? <ExternalLink size={14} aria-hidden="true" className="sh-tile__arrow" /> : <ArrowRight size={14} aria-hidden="true" className="sh-tile__arrow" />) : null}</>;
      const meta = <span className="sh-tile__meta">{stale ? `Not updated since ${ago(tile.updated_at)}` : [tile.message !== tile.detail ? tile.detail : null, `Updated ${ago(tile.updated_at)}`].filter(Boolean).join(" · ")}</span>;
      const text = <>
        {tile.value ? <span className="sh-tile__value">{tile.value}</span> : null}
        {tile.message ? <span className="sh-tile__message">{tile.message}</span> : null}
      </>;
      if (tile.html) {
        // Author HTML may hold its own links, so the tile is not one big link; the title is.
        const heading = internal ? <Link to={tile.link!} className="sh-tile__top sh-tile__toplink">{top}</Link>
          : external ? <a href={tile.link} target="_blank" rel="noopener noreferrer" className="sh-tile__top sh-tile__toplink">{top}</a>
          : <span className="sh-tile__top">{top}</span>;
        return <div key={tile.id} className="sh-tile sh-tile--html" data-status={status}>{heading}{text}<TileHtml html={tile.html} />{meta}</div>;
      }
      const body = <><span className="sh-tile__top">{top}</span>{text}{meta}</>;
      if (internal) return <Link key={tile.id} to={tile.link!} className="sh-tile" data-status={status}>{body}</Link>;
      if (external) return <a key={tile.id} href={tile.link} target="_blank" rel="noopener noreferrer" className="sh-tile" data-status={status}>{body}</a>;
      return <div key={tile.id} className="sh-tile" data-status={status}>{body}</div>;
    })}
  </section>;
}

/** Compact health cell for table views. */
export function HealthCell({ check }: { check: SiteCheck | undefined }) {
  if (!check) return <span className="sh-dim">Not checked</span>;
  return <Signals check={check} compact />;
}
