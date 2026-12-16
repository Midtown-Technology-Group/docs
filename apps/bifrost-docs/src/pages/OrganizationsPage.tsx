import { OrganizationDirectory } from "@/components/OrganizationDirectory";
import { useRecentRecords } from "@/components/layout/recentRecords";
import "./HomePages.css";

/** Read-only organization directory. Management stays in Bifrost. */
export function OrganizationsPage() {
  const pinned = useRecentRecords().filter(record => record.kind === "organizations").map(record => record.id);
  return <div className="docs-page home-page">
    <header className="home-hero"><div><p className="home-hero__kicker">Directory</p><h1>Organizations</h1><p>Recently opened organizations are listed first.</p></div></header>
    <OrganizationDirectory pinned={pinned} />
  </div>;
}
