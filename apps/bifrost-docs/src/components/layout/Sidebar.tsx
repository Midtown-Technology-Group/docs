import { assetIcon } from "@/components/AssetIcon";
import { useEffect, useMemo, useState } from "react";
import { Link, NavLink, useLocation } from "react-router-dom";
import { FileText, Home, KeyRound, MapPin, PanelLeft, PanelLeftClose, Search, X, Globe, ShieldCheck, Server } from "lucide-react";
import { tables, useWorkflowMutation } from "@/lib/data";
import { cn } from "@/lib/ds-utils";
import { coreCountTargets, isCatalogKind } from "@/lib/catalog";
import { canSeeType, useMyAccess } from "@/lib/docs-settings";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { BfAlert } from "@/components/bifrost/BfAlert";
import { BfButton } from "@/components/bifrost/BfButton";
import { loadTableCountsSnapshot, queryAllPages, type TableQuery } from "@/lib/table-query";
import { groupGlobalAssetTypes, loadAssetTypeCounts } from "@/lib/global-asset-types";
import { useTableInvalidations } from "@/lib/table-realtime";
import { useDocsOrganizations } from "./useDocsOrganizations";
import { useSidebarCollapse } from "./useSidebarCollapse";
import { useMediaQuery } from "@/lib/use-media-query";
import { readNavSnapshot, writeNavSnapshot } from "@/lib/nav-snapshot";
import { NAVIGATION_UPDATED_EVENT, NAVIGATION_WORKFLOW, normalizeNavigation, reconcileNavigation, type DocsNavigation } from "@/lib/navigation";

/** Syncs and imports change rows continuously; recount the sidebar at most this often. */
const NAV_REFRESH_INTERVAL_MS = 12_000;
import { BifrostSignature } from "./BifrostSignature";
import { RecentDropdown } from "./RecentDropdown";
import { ChevronDown } from "lucide-react";

type SidebarCounts = Record<string, number>;

function useCoreCounts(organizationId: string, viewerId: string, ready = true) {
  const [counts, setCounts] = useState<SidebarCounts>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [tableIds, setTableIds] = useState<string[]>([]);
  const [tableScope, setTableScope] = useState("");
  const [snapshotScope, setSnapshotScope] = useState("");
  const scope = `core-counts:${organizationId}`;
  useEffect(() => {
    const cached = readNavSnapshot<SidebarCounts>(viewerId, scope);
    setCounts(cached ?? {}); setTableIds([]); setTableScope(""); setSnapshotScope(cached ? scope : ""); setLoading(true); setError("");
  }, [scope, viewerId]);
  useEffect(() => {
    let active = true;
    if (!ready) return; // an empty organization means "global" only once the caller's scope is known
    setLoading(true); setError("");
    loadTableCountsSnapshot(
      tables.query as TableQuery,
      coreCountTargets(organizationId),
      undefined,
      { isCurrent: () => active },
    )
      .then((next) => { if (active) { setCounts(next.counts); writeNavSnapshot(viewerId, scope, next.counts); setTableIds(next.tableIds); setTableScope(scope); setSnapshotScope(scope); setLoading(false); } })
      .catch((failure: unknown) => { if (active) { setCounts({}); setTableIds([]); setTableScope(""); setSnapshotScope(""); setError(failure instanceof Error ? failure.message : String(failure)); setLoading(false); } });
    return () => {
      active = false;
    };
  }, [organizationId, refresh, scope, ready, viewerId]);
  useTableInvalidations(tableScope === scope ? tableIds : [], organizationId || null, () => setRefresh((value) => value + 1), () => { setCounts({}); setTableIds([]); setTableScope(""); setSnapshotScope(""); setLoading(false); setError(""); }, 250, NAV_REFRESH_INTERVAL_MS);
  return { counts, loading, error, hasSnapshot: snapshotScope === scope, retry: () => setRefresh((value) => value + 1) };
}

type SidebarAssetType = { id: string; name: string; icon?: string; count?: number };

/** Asset types plus their enabled record counts, counted the same way as the core entries. */
function useAssetTypes(organizationId: string, viewerId: string, ready = true) {
  const [types, setTypes] = useState<SidebarAssetType[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [tableIds, setTableIds] = useState<string[]>([]);
  const [tableScope, setTableScope] = useState("");
  const [snapshotScope, setSnapshotScope] = useState("");
  const scope = `asset-types:${organizationId}`;
  useEffect(() => {
    const cached = readNavSnapshot<SidebarAssetType[]>(viewerId, scope);
    setTypes(Array.isArray(cached) ? cached : []); setTableIds([]); setTableScope(""); setSnapshotScope(Array.isArray(cached) ? scope : ""); setLoading(true); setError("");
  }, [scope, viewerId]);
  useEffect(() => {
    let active = true;
    let tableId: string | null = null;
    let loadedTypes: SidebarAssetType[] = [];
    if (!ready) return;
    setLoading(true); setError("");
    queryAllPages(tables.query as TableQuery, "docs-flexible-asset-types", { order_by: "name", order_dir: "asc" }, {
      isCurrent: () => active,
      onTableResolved: (id) => { tableId = id; },
    }).then(async (rows) => {
      if (!active || rows === null) return;
      const groups = groupGlobalAssetTypes(rows);
      // Names and links are usable before the individual badge totals arrive.
      loadedTypes = groups.map(({ id, name, icon }) => ({ id, name, icon }));
      setTypes(previous => {
        const badges = new Map(previous.map(item => [item.id, item.count]));
        return loadedTypes.map(item => ({ ...item, count: badges.get(item.id) }));
      });
      setSnapshotScope(scope);
      const counts = await loadAssetTypeCounts(tables.query as TableQuery, groups, organizationId, { isCurrent: () => active });
      if (!active) return;
      setTableIds([...new Set([...(tableId ? [tableId] : []), ...counts.tableIds])]);
      setTableScope(scope);
      setSnapshotScope(scope);
      const next = groups.map((group) => ({ id: group.id, name: group.name, icon: group.icon, count: counts.counts[group.id] ?? 0 }));
      setTypes(next);
      writeNavSnapshot(viewerId, scope, next);
      setLoading(false);
    }).catch((failure: unknown) => {
      if (active) { setTypes(loadedTypes); setError(failure instanceof Error ? failure.message : String(failure)); setLoading(false); }
    });
    return () => { active = false; };
  }, [organizationId, refresh, scope, ready, viewerId]);
  useTableInvalidations(tableScope === scope ? tableIds : [], organizationId || null, () => setRefresh((value) => value + 1), () => { setTypes([]); setTableIds([]); setTableScope(""); setSnapshotScope(""); setLoading(false); setError(""); }, 250, NAV_REFRESH_INTERVAL_MS);
  return { types, loading, error, hasSnapshot: snapshotScope === scope, retry: () => setRefresh((value) => value + 1) };
}

function NavItem({
  name,
  href,
  icon: Icon,
  count,
  onClick,
  isCollapsed,
  isCurrent,
}: {
  name: string;
  href: string;
  icon: React.ComponentType<{ className?: string }>;
  count?: number;
  onClick?: () => void;
  isCollapsed?: boolean;
  isCurrent?: boolean;
}) {
  const { pathname, search } = useLocation();
  const active = isCurrent ?? (href.includes("?") ? `${pathname}${search}` === href : pathname === href || (href !== "/" && !/^\/org\/[^/]+$/.test(href) && pathname.startsWith(`${href}/`)));
  const linkContent = (
    <Link
      to={href}
      data-sidebar-nav-item
      data-active={active || undefined}
      aria-current={active ? "page" : undefined}
      aria-label={name}
      onClick={onClick}
      className={cn(
        "flex items-center rounded-md text-sm font-medium transition-colors",
        isCollapsed ? "justify-center px-2 py-2" : "justify-between gap-3 px-3 py-2",
        active
          ? "bg-sidebar-accent text-sidebar-accent-foreground"
          : "text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground",
      )}
    >
      <span className={cn("flex min-w-0 items-center", isCollapsed ? "" : "gap-3")}>
        <Icon className="h-4 w-4 shrink-0" />
        {!isCollapsed && <span className="truncate" title={name}>{name}</span>}
      </span>
      {!isCollapsed && count !== undefined && (
        <Badge variant="secondary" className="shrink-0 tabular-nums" title={`${count.toLocaleString()} enabled records`}>
          {count.toLocaleString()}
        </Badge>
      )}
    </Link>
  );

  if (!isCollapsed) return linkContent;
  return (
    <Tooltip delayDuration={0}>
      <TooltipTrigger asChild>{linkContent}</TooltipTrigger>
      <TooltipContent side="right" sideOffset={8}>
        <span className="flex items-center gap-2">
          <span>{name}</span>
          {count !== undefined && (
            <Badge variant="secondary" className="tabular-nums text-xs">
              {count.toLocaleString()} enabled
            </Badge>
          )}
        </span>
      </TooltipContent>
    </Tooltip>
  );
}

function NavSection({
  title,
  children,
  isCollapsed,
  count,
}: {
  title: string;
  children: React.ReactNode;
  isCollapsed?: boolean;
  count?: number;
}) {
  const [isOpen, setIsOpen] = useState(true);
  if (isCollapsed) return <div className="space-y-0.5">{children}</div>;
  return (
    <Collapsible open={isOpen} onOpenChange={setIsOpen}>
      <CollapsibleTrigger data-sidebar-section className="flex items-center gap-1 w-full text-left text-xs font-semibold uppercase hover:text-sidebar-foreground transition-colors">
        <span className="min-w-0 truncate" title={title}>{title}</span>
        {count !== undefined && <span className="shrink-0 rounded bg-secondary px-1.5 py-0.5 tracking-normal tabular-nums text-secondary-foreground" title={`${count.toLocaleString()} enabled records`}>{count.toLocaleString()}</span>}
        <ChevronDown className={cn("ml-auto h-3.5 w-3.5 shrink-0 transition-transform duration-200", isOpen ? "rotate-0" : "-rotate-90")} />
      </CollapsibleTrigger>
      <CollapsibleContent className="space-y-0.5 mt-1">{children}</CollapsibleContent>
    </Collapsible>
  );
}


export function Sidebar({
  isMobileMenuOpen,
  setIsMobileMenuOpen,
  onSearchClick,
}: {
  isMobileMenuOpen: boolean;
  setIsMobileMenuOpen: (open: boolean) => void;
  onSearchClick: () => void;
}) {
  const { organizationId, settled, viewerId } = useDocsOrganizations();
  const { pathname, search } = useLocation();
  const catalogKind = new URLSearchParams(search).get("type");
  const documentCatalog = /^(?:\/org\/[^/]+)?\/browse$/.test(pathname) && (!isCatalogKind(catalogKind) || catalogKind === "documents");
  const documentWorkspace = Boolean(organizationId) && (documentCatalog || /^(?:\/org\/[^/]+)?\/documents(?:\/|$)/.test(pathname));
  // The folder tree only sits beside the sidebar on wide screens; elsewhere keep names by default.
  const wide = useMediaQuery("(min-width: 1024px)");
  const { isCollapsed: desktopCollapsed, toggle } = useSidebarCollapse(documentWorkspace && wide);
  const [isMobile, setIsMobile] = useState(() => typeof window.matchMedia === "function" ? !window.matchMedia("(min-width: 640px)").matches : false);
  const isCollapsed = desktopCollapsed && !isMobile;
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const media = window.matchMedia("(min-width: 640px)");
    const update = () => { setIsMobile(!media.matches); if (media.matches) setIsMobileMenuOpen(false); };
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, [setIsMobileMenuOpen]);
  const href = (kind: string) => organizationId ? `/org/${organizationId}/${kind === "flexible-assets" ? "assets" : kind}` : `/global/${kind}`;
  const { counts, hasSnapshot: hasCountsSnapshot, error: countsError, retry: retryCounts } = useCoreCounts(organizationId, viewerId ?? "", settled);
  const { types, hasSnapshot: hasTypesSnapshot, error: typesError, retry: retryTypes } = useAssetTypes(organizationId, viewerId ?? "", settled);
  const navigationWorkflow = useWorkflowMutation<DocsNavigation>(NAVIGATION_WORKFLOW);
  const [savedNavigation, setSavedNavigation] = useState<DocsNavigation | null>(null);
  const [navigationError, setNavigationError] = useState("");
  const [navigationRefresh, setNavigationRefresh] = useState(0);
  useEffect(() => {
    let active = true;
    navigationWorkflow.mutate().then((result) => {
      if (active) { setSavedNavigation(normalizeNavigation(result)); setNavigationError(""); }
    }).catch((failure: unknown) => {
      if (active) { setNavigationError(failure instanceof Error ? failure.message : String(failure)); }
    });
    return () => { active = false; };
    // The workflow hook supplies a stable mutate function; reload only when explicitly requested.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [navigationRefresh]);
  useEffect(() => {
    const onNavigationUpdated = (event: Event) => {
      const layout = (event as CustomEvent<unknown>).detail;
      setSavedNavigation(normalizeNavigation(layout)); setNavigationError("");
    };
    window.addEventListener(NAVIGATION_UPDATED_EVENT, onNavigationUpdated);
    return () => window.removeEventListener(NAVIGATION_UPDATED_EVENT, onNavigationUpdated);
  }, []);
  const closeMobileMenu = () => setIsMobileMenuOpen(false);
  const access = useMyAccess(organizationId);
  const visibleTypes = types.filter((item) => canSeeType(access, "flexible-assets", item.id));
  const navigationItems = useMemo(() => {
    const native = ["passwords", "locations", "documents", "domains", "ssl-certificates", "racks"].filter((item) => canSeeType(access, item));
    return [...native, ...visibleTypes.map((type) => `asset:${type.id}`)];
  }, [access, visibleTypes]);
  const navigationLayout = useMemo(() => savedNavigation ? reconcileNavigation(savedNavigation, navigationItems) : null, [savedNavigation, navigationItems]);
  const navigationItem = (key: string) => {
    const native = {
      passwords: { name: "Passwords", icon: KeyRound, href: href("passwords"), count: counts.passwords },
      locations: { name: "Locations", icon: MapPin, href: href("locations"), count: counts.locations },
      documents: { name: "Documents", icon: FileText, href: href("documents"), count: counts.documents, isCurrent: documentCatalog || undefined },
      domains: { name: "Domains", icon: Globe, href: href("domains"), count: counts.domains },
      "ssl-certificates": { name: "SSL certificates", icon: ShieldCheck, href: href("ssl-certificates"), count: counts["ssl-certificates"] },
      racks: { name: "Racks", icon: Server, href: href("racks"), count: counts.racks },
    } as const;
    if (key in native) return native[key as keyof typeof native];
    const type = visibleTypes.find((item) => `asset:${item.id}` === key);
    return type ? { name: type.name, icon: assetIcon(type.icon), href: organizationId ? `/org/${organizationId}/assets/${type.id}` : `/global/assets/${type.id}`, count: type.count } : null;
  };
  const loading = (!hasCountsSnapshot && !countsError) || (!hasTypesSnapshot && !typesError) || !savedNavigation;

  const navigation = (
      <aside
        className={cn(
          "docs-shell__sidebar",
          isMobile
            ? "docs-shell__sidebar--dialog"
            : undefined,
        )}
        data-collapsed={isCollapsed || undefined}
      >
        <div className="docs-shell__rail-top">
          <NavLink to="/" className="docs-shell__rail-brand" aria-label="Bifrost Docs home" onClick={closeMobileMenu}>
            <BifrostSignature product="Docs" />
          </NavLink>
          <div className="docs-shell__rail-controls" aria-label="Catalog tools">
            <Button variant="ghost" className="docs-shell__rail-control" onClick={() => { closeMobileMenu(); onSearchClick(); }} aria-label="Search catalog">
              <Search aria-hidden="true" />
              {!isCollapsed && <span>Search catalog</span>}
            </Button>
            <RecentDropdown collapsed={isCollapsed} onNavigate={closeMobileMenu} />
          </div>
        </div>
        <div className="docs-shell__rail-actions">
          {isMobile ? <Button variant="ghost" size="icon" className="docs-shell__rail-close" onClick={closeMobileMenu} aria-label="Close navigation">
            <X className="h-5 w-5" />
          </Button> : <Tooltip delayDuration={0}>
            <TooltipTrigger asChild>
              <Button variant="ghost" size="icon-sm" className="docs-shell__rail-toggle" onClick={toggle} aria-label={isCollapsed ? "Expand sidebar" : "Collapse sidebar"} aria-expanded={!isCollapsed}>
                {isCollapsed ? <PanelLeft className="h-4 w-4" /> : <PanelLeftClose className="h-4 w-4" />}
              </Button>
            </TooltipTrigger>
            <TooltipContent side="right" sideOffset={8}>{isCollapsed ? "Expand sidebar" : "Collapse sidebar"}</TooltipContent>
          </Tooltip>}
        </div>
        <nav className="docs-shell__sidebar-nav" aria-label="Documentation navigation" aria-busy={loading}>
          {(
            <div className="space-y-6">
              {countsError && <BfAlert tone="danger" title="Navigation counts could not load">{countsError}<div className="mt-2"><BfButton variant="secondary" onClick={retryCounts}>Retry</BfButton></div></BfAlert>}
              {navigationError && <BfAlert tone="danger" title="Navigation layout could not load">{navigationError}<div className="mt-2"><BfButton variant="secondary" onClick={() => setNavigationRefresh((value) => value + 1)}>Retry</BfButton></div></BfAlert>}
              <NavItem name="Home" href={organizationId ? `/org/${organizationId}` : "/"} icon={Home} onClick={closeMobileMenu} isCollapsed={isCollapsed} />
              {typesError ? !isCollapsed && <BfAlert tone="danger" title="Asset types could not load">{typesError}<div className="mt-2"><BfButton variant="secondary" onClick={retryTypes}>Retry</BfButton></div></BfAlert> : null}
              {!hasTypesSnapshot ? !isCollapsed && <div className="space-y-2 px-3 py-1" aria-label="Loading asset types">{[0, 1, 2, 3].map(key => <div key={key} className="h-4 rounded bg-[var(--bf-cool)]" style={{ width: `${60 + key * 8}%` }} />)}</div> : null}
              {navigationLayout?.sections.map((section) => {
                const entries = section.items.map(navigationItem).filter((item): item is NonNullable<typeof item> => item !== null);
                const total = entries.every(item => item.count !== undefined) ? entries.reduce((sum, item) => sum + (item.count ?? 0), 0) : undefined;
                return <NavSection key={section.id} title={section.name} isCollapsed={isCollapsed} count={total}>{entries.map((item) => <NavItem key={item.href} {...item} onClick={closeMobileMenu} isCollapsed={isCollapsed} />)}</NavSection>;
              })}
              {navigationLayout?.unsectioned.length ? (
                <div className="space-y-0.5">
                  {navigationLayout.unsectioned.map(navigationItem).map(item => item && (
                    <NavItem key={item.href} {...item} onClick={closeMobileMenu} isCollapsed={isCollapsed} />
                  ))}
                </div>
              ) : null}
            </div>
          )}
        </nav>
      </aside>
  );
  if (isMobile) return <TooltipProvider><Dialog open={isMobileMenuOpen} onOpenChange={setIsMobileMenuOpen}><DialogContent showCloseButton={false} aria-describedby={undefined} className="left-0 top-0 h-full max-h-none w-64 max-w-[calc(100vw-3rem)] translate-x-0 translate-y-0 gap-0 p-0"><DialogTitle className="sr-only">Documentation navigation</DialogTitle>{navigation}</DialogContent></Dialog></TooltipProvider>;
  return <TooltipProvider>{navigation}</TooltipProvider>;
}
