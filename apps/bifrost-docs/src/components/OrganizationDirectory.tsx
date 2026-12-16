import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ChevronRight, Search } from "lucide-react";
import { BfAlert } from "@/components/bifrost/BfAlert";
import { BfButton } from "@/components/bifrost/BfButton";
import { Skeleton } from "@/components/ui/skeleton";
import { useDocsOrganizations } from "@/components/layout/useDocsOrganizations";

const initials = (name: string) => name.replace(/[^\p{L}\p{N} ]/gu, " ").split(/\s+/).filter(Boolean).slice(0, 2).map(word => word[0]!.toUpperCase()).join("") || "?";
const hue = (id: string) => [...id].reduce((sum, char) => (sum * 31 + char.charCodeAt(0)) % 360, 7);

/** Searchable organization launcher shared by the dashboard and the directory page. */
export function OrganizationDirectory({ pinned = [] }: { pinned?: string[] }) {
  const navigate = useNavigate();
  const { organizations, setOrganizationId, loading, error, retry } = useDocsOrganizations();
  const [search, setSearch] = useState("");
  const query = search.trim().toLowerCase();
  const ordered = useMemo(() => {
    const rank = new Map(pinned.map((id, index) => [id, index]));
    return [...organizations].sort((a, b) => (rank.get(a.id) ?? 1e6) - (rank.get(b.id) ?? 1e6) || a.name.localeCompare(b.name));
  }, [organizations, pinned]);
  const matches = ordered.filter(org => !query || org.name.toLowerCase().includes(query));
  const open = (id: string) => { setOrganizationId(id); navigate(`/org/${encodeURIComponent(id)}`); };
  return <section className="org-directory" aria-label="Organizations">
    <label className="org-directory__search"><Search size={15} aria-hidden="true" /><span className="sr-only">Search organizations</span>
      <input type="search" aria-label="Search organizations" placeholder={`Search ${organizations.length || ""} organizations…`} value={search} onChange={event => setSearch(event.target.value)}
        onKeyDown={event => { if (event.key === "Enter" && matches[0]) open(matches[0].id); }} />
    </label>
    {error ? <BfAlert tone="danger" title="Organizations could not load">{error}<BfButton variant="secondary" onClick={retry}>Retry</BfButton></BfAlert>
      : loading ? <div className="org-directory__grid" aria-label="Loading organizations">{Array.from({ length: 9 }, (_, key) => <Skeleton key={key} className="h-14 w-full" />)}</div>
      : !matches.length ? <p className="org-directory__empty">{organizations.length ? `No organizations match “${search.trim()}”.` : "No organizations are available to your account."}</p>
      : <ul className="org-directory__grid">{matches.map(org => <li key={org.id}>
          <button type="button" className="org-directory__item" onClick={() => open(org.id)}>
            <span className="org-directory__avatar" style={{ "--org-hue": hue(org.id) } as React.CSSProperties} aria-hidden="true">{initials(org.name)}</span>
            <span className="org-directory__name" title={org.name}>{org.name}</span>
            <ChevronRight size={15} aria-hidden="true" />
          </button>
        </li>)}</ul>}
  </section>;
}
