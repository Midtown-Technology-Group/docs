import { Link, Navigate } from "react-router-dom";
import { Building2, FileText, History, Search } from "lucide-react";
import { useBifrostContext } from "bifrost";
import { OrganizationDirectory } from "@/components/OrganizationDirectory";
import { useDocsOrganizations } from "@/components/layout/useDocsOrganizations";
import { useRecentRecords } from "@/components/layout/recentRecords";
import { openCatalogSearch, RECORD_ICONS } from "./OrgHomePage";
import "./HomePages.css";

const ROUTES: Record<string, string> = { documents: "documents", passwords: "passwords", locations: "locations", domains: "domains", "ssl-certificates": "ssl-certificates", racks: "racks", "flexible-assets": "flexible-assets" };

export function DashboardPage() {
  const { organizations, mode, loading } = useDocsOrganizations();
  const context = useBifrostContext() as { user?: { name?: string } } | undefined;
  const recent = useRecentRecords();
  const names = new Map(organizations.map(organization => [organization.id, organization.name]));
  if (!loading && mode.kind === "fixed") return <Navigate replace to={`/org/${encodeURIComponent(mode.organizationId)}`} />;
  const recentOrganizations = recent.filter(record => record.kind === "organizations").map(record => record.id);
  const recentItems = recent.filter(record => record.kind !== "organizations" && ROUTES[record.kind]).slice(0, 6);
  const firstName = context?.user?.name?.split(" ")[0];
  return <div className="docs-page home-page">
    <header className="home-hero">
      <div><p className="home-hero__kicker">Bifrost Docs</p><h1>{firstName ? `Welcome back, ${firstName}` : "Welcome back"}</h1><p>Open an organization to browse its documents, passwords, and assets.</p></div>
      <button type="button" className="home-search" onClick={openCatalogSearch}><Search size={16} aria-hidden="true" /><span>Search all documentation…</span><kbd>⌘K</kbd></button>
    </header>
    {recentItems.length > 0 && <section aria-labelledby="dashboard-recent"><h2 id="dashboard-recent" className="home-section-title"><History size={15} aria-hidden="true" />Jump back in</h2>
      <ul className="home-recent-strip">{recentItems.map(record => { const Icon = RECORD_ICONS[record.kind] ?? FileText; return <li key={`${record.kind}:${record.id}`}><Link to={`/org/${encodeURIComponent(record.organizationId)}/${ROUTES[record.kind]}/${encodeURIComponent(record.id)}`}><Icon size={16} aria-hidden="true" /><span><strong>{record.name}</strong><small>{names.get(record.organizationId) ?? "Organization"}</small></span></Link></li>; })}</ul>
    </section>}
    <section aria-labelledby="dashboard-orgs"><h2 id="dashboard-orgs" className="home-section-title"><Building2 size={15} aria-hidden="true" />Organizations</h2><OrganizationDirectory pinned={recentOrganizations} /></section>
  </div>;
}
