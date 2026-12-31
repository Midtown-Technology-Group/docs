import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowRight, Clock3, FileText, History, KeyRound, Layers, MapPin, Search, type LucideIcon, Globe, ShieldCheck, Printer, Server } from "lucide-react";
import { tables } from "@/lib/data";
import { BfAlert } from "@/components/bifrost/BfAlert";
import { BfButton } from "@/components/bifrost/BfButton";
import { Skeleton } from "@/components/ui/skeleton";
import { useDocsOrganizations } from "@/components/layout/useDocsOrganizations";
import { trackRecentRecord, useRecentRecords } from "@/components/layout/recentRecords";
import { relativeTime } from "@/components/wiki/DocumentReader";
import { coreCountTargets, enabledRecordWhere } from "@/lib/catalog";
import { canSeeType, useMyAccess } from "@/lib/docs-settings";
import { DashTiles } from "@/components/site/SiteHealth";
import "./HomePages.css";

type Tile = { kind: string; route: string; label: string; icon: LucideIcon };
const TILES: Tile[] = [
  { kind: "documents", route: "documents", label: "Documents", icon: FileText },
  { kind: "passwords", route: "passwords", label: "Passwords", icon: KeyRound },
  { kind: "locations", route: "locations", label: "Locations", icon: MapPin },
  { kind: "domains", route: "domains", label: "Domains", icon: Globe },
  { kind: "ssl-certificates", route: "ssl-certificates", label: "SSL certificates", icon: ShieldCheck },
  { kind: "racks", route: "racks", label: "Racks", icon: Server },
  { kind: "flexible-assets", route: "assets", label: "Assets", icon: Layers },
];
export const RECORD_ICONS: Record<string, LucideIcon> = { documents: FileText, passwords: KeyRound, locations: MapPin, domains: Globe, "ssl-certificates": ShieldCheck, racks: Server, "flexible-assets": Layers };
const KIND_LABELS: Record<string, string> = { documents: "Document", passwords: "Password", locations: "Location", domains: "Domain", "ssl-certificates": "SSL certificate", racks: "Rack", "flexible-assets": "Asset" };

type RecentDocument = { id: string; name: string; updated?: string };

function useOrganizationOverview(organizationId: string) {
  const [state, setState] = useState<{ counts: Record<string, number | null>; documents: RecentDocument[] | null; error: string }>({ counts: {}, documents: null, error: "" });
  useEffect(() => {
    if (!organizationId) return;
    let active = true;
    setState({ counts: {}, documents: null, error: "" });
    const targets = [...coreCountTargets(organizationId), {
      key: "flexible-assets", table: "docs-assets", where: { ...enabledRecordWhere(), organization_id: organizationId },
    }];
    for (const tile of targets) {
      tables.query(tile.table, { limit: 1, where: tile.where })
        .then(result => { if (active) setState(current => ({ ...current, counts: { ...current.counts, [tile.key]: Number(result?.total) || 0 } })); })
        .catch(() => { if (active) setState(current => ({ ...current, counts: { ...current.counts, [tile.key]: null } })); });
    }
    tables.query("docs-documents", { where: { organization_id: organizationId, archived: { ne: true } }, limit: 8, skip_count: true, order_by: "source_updated_at", order_dir: "desc" })
      .then(result => {
        if (!active) return;
        const documents = (Array.isArray(result?.documents) ? result.documents : []).map((row: { id: string; data?: Record<string, unknown> }) => ({ id: row.id, name: typeof row.data?.name === "string" && row.data.name ? row.data.name : "Untitled document", updated: typeof row.data?.source_updated_at === "string" ? row.data.source_updated_at : undefined }));
        setState(current => ({ ...current, documents }));
      })
      .catch((failure: unknown) => { if (active) setState(current => ({ ...current, documents: [], error: failure instanceof Error ? failure.message : String(failure) })); });
    return () => { active = false; };
  }, [organizationId]);
  return state;
}

export function openCatalogSearch() {
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true }));
}

export function OrgHomePage() {
  const { organizationId, selected, loading, error, retry, viewerId, viewerSettled } = useDocsOrganizations();
  useEffect(() => {
    if (viewerSettled && viewerId && !loading && selected?.id === organizationId) {
      trackRecentRecord(viewerId, { id: selected.id, kind: "organizations", name: selected.name, organizationId: selected.id });
    }
  }, [viewerId, viewerSettled, loading, organizationId, selected?.id, selected?.name]);
  const recent = useRecentRecords().filter((record) => record.kind !== "organizations" && record.organizationId === organizationId).slice(0, 8);
  const overview = useOrganizationOverview(selected ? organizationId : "");
  const access = useMyAccess(organizationId);
  if (loading) return <div className="docs-page home-page"><Skeleton className="h-10 w-64" /><div className="home-tiles">{TILES.map((item) => <Skeleton key={item.kind} className="h-24" />)}</div></div>;
  if (error) return <div className="docs-page"><BfAlert tone="danger" title="Organization could not load">{error}<BfButton variant="secondary" onClick={retry}>Retry</BfButton></BfAlert></div>;
  if (!selected) return <div className="docs-page"><BfAlert tone="warning" title="Organization unavailable">This organization is outside your Bifrost scope or no longer exists.</BfAlert><Link to="/organizations">Browse organizations</Link></div>;
  const base = `/org/${encodeURIComponent(organizationId)}`;
  return <div className="docs-page home-page">
    <header className="home-hero">
      <div><p className="home-hero__kicker">Organization</p><h1>{selected.name}</h1></div>
      <div className="home-hero__tools">
        <button type="button" className="home-search" onClick={openCatalogSearch}><Search size={16} aria-hidden="true" /><span>Search this organization…</span><kbd>⌘K</kbd></button>
        <Link to={`${base}/runbook`} className="home-hero__action"><Printer size={15} aria-hidden="true" />Print runbook</Link>
      </div>
    </header>
    <DashTiles organizationId={organizationId} />
    <nav className="home-tiles" aria-label="Record types">
      {TILES.filter(tile => canSeeType(access, tile.kind) || (tile.kind === "flexible-assets" && !access.allTypes && [...access.types].some(key => key.length === 36))).map(tile => { const count = overview.counts[tile.kind]; return <Link key={tile.kind} to={`${base}/${tile.route}`} className="home-tile">
        <span className="home-tile__icon"><tile.icon size={18} aria-hidden="true" /></span>
        <span className="home-tile__count">{count === undefined ? <span className="home-tile__placeholder" aria-label="Loading" /> : count === null ? "—" : count.toLocaleString()}</span>
        <span className="home-tile__label">{tile.label}<ArrowRight size={14} aria-hidden="true" /></span>
      </Link>; })}
    </nav>
    <div className="home-columns">
      <section className="home-panel" aria-labelledby="home-updated">
        <header><h2 id="home-updated"><Clock3 size={15} aria-hidden="true" />Recently updated documents</h2><Link to={`${base}/documents`}>All documents</Link></header>
        {overview.documents === null ? <div className="home-list-skeleton">{Array.from({ length: 5 }, (_, i) => <Skeleton key={i} className="h-5" />)}</div>
          : overview.documents.length ? <ul className="home-list">{overview.documents.map(document => { const time = relativeTime(document.updated); return <li key={document.id}><Link to={`${base}/documents/${encodeURIComponent(document.id)}`}><FileText size={15} aria-hidden="true" /><span className="home-list__name">{document.name}</span>{time && <span className="home-list__meta" title={time.exact}>{time.label}</span>}</Link></li>; })}</ul>
          : <p className="home-empty">{overview.error ? "Documents could not load." : "No documents yet."} {!overview.error && <Link to={`${base}/documents/new`}>Write the first one</Link>}</p>}
      </section>
      <section className="home-panel" aria-labelledby="home-recent">
        <header><h2 id="home-recent"><History size={15} aria-hidden="true" />Recently viewed</h2></header>
        {recent.length ? <ul className="home-list">{recent.map(record => { const Icon = RECORD_ICONS[record.kind] ?? FileText; return <li key={`${record.kind}:${record.id}`}><Link to={`${base}/${record.kind}/${encodeURIComponent(record.id)}`}><Icon size={15} aria-hidden="true" /><span className="home-list__name">{record.name}</span><span className="home-list__meta">{KIND_LABELS[record.kind] ?? ""}</span></Link></li>; })}</ul>
          : <p className="home-empty">Records you open here will appear in this list.</p>}
      </section>
    </div>
  </div>;
}
