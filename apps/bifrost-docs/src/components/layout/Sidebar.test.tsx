import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  subscribe: vi.fn(),
  organizationId: "org-a",
}));
vi.mock("bifrost", () => ({ tables: { query: mocks.query, subscribe: mocks.subscribe }, useWorkflowMutation: () => ({ mutate: async () => ({ all_types: true, types: [] }), loading: false }) }));
vi.mock("./useDocsOrganizations", () => ({ useDocsOrganizations: () => ({ organizationId: mocks.organizationId, selected: { id: mocks.organizationId, name: "Example" } }) }));

import { OrgHomePage } from "@/pages/OrgHomePage";
import { Sidebar } from "./Sidebar";

function response(table: string) {
  return table === "docs-flexible-asset-types"
    ? { table_id: "asset-types-uuid", documents: [{ id: "type-1", data: { name: "Endpoints" } }], total: 1 }
    : { table_id: `${table}-uuid`, documents: [], total: 2 };
}

afterEach(() => {
  cleanup();
  mocks.query.mockReset();
  mocks.subscribe.mockReset();
  mocks.organizationId = "org-a";
  localStorage.clear();
});

describe("Sidebar realtime data", () => {
  it.each(["org-a", ""])("counts enabled records and legacy native rows in sidebar scope %s", async (organizationId) => {
    mocks.organizationId = organizationId;
    const expected = organizationId ? 2 : 3;
    const countTables = ["docs-passwords", "docs-locations", "docs-documents", "docs-domains", "docs-ssl-certificates"];
    mocks.query.mockImplementation(async (table: string, options: { where?: Record<string, unknown>; limit: number }) => {
      if (!countTables.includes(table)) return response(table);
      const rows = [
        { id: "active", data: { organization_id: "org-a", is_enabled: true } as Record<string, unknown> },
        { id: "legacy", data: { organization_id: "org-a" } as Record<string, unknown> },
        { id: "disabled", data: { organization_id: "org-a", is_enabled: false } as Record<string, unknown> },
        { id: "other", data: { organization_id: "org-b", is_enabled: true } as Record<string, unknown> },
        // Archived documents and passwords stay out of their counts, like their lists.
        ...(table === "docs-documents" || table === "docs-passwords" ? [{ id: "archived", data: { organization_id: "org-a", is_enabled: true, archived: true } as Record<string, unknown> }] : []),
      ].filter(row => (!options.where?.organization_id || row.data.organization_id === options.where.organization_id)
        && ((options.where?.is_enabled as { ne?: boolean })?.ne !== false || row.data.is_enabled !== false)
        && ((options.where?.archived as { ne?: boolean })?.ne !== true || row.data.archived !== true));
      return { table_id: `${table}-uuid`, documents: rows.slice(0, options.limit), total: rows.length };
    });
    mocks.subscribe.mockReturnValue(vi.fn());
    const originalMatchMedia = window.matchMedia;
    Object.defineProperty(window, "matchMedia", { configurable: true, value: () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }) });
    try {
      render(<MemoryRouter initialEntries={[organizationId ? "/org/org-a/configurations" : "/global"]}><Sidebar isMobileMenuOpen={false} setIsMobileMenuOpen={vi.fn()} onSearchClick={vi.fn()} /></MemoryRouter>);
      for (const name of ["Passwords", "Locations", "Documents", "Domains", "SSL certificates"]) {
        await waitFor(() => expect(screen.getByRole("link", { name }).querySelector(".tabular-nums")).toHaveTextContent(String(expected)));
        expect(screen.getByRole("link", { name }).querySelector(".tabular-nums")).toHaveAttribute("title", `${expected} enabled records`);
      }
      for (const [table, options] of mocks.query.mock.calls.filter(([table]) => countTables.includes(table))) {
        expect(options.limit).toBe(1);
        expect(options.where).toEqual({
          is_enabled: { ne: false },
          ...(organizationId ? { organization_id: organizationId } : {}),
          ...(["docs-documents", "docs-passwords", "docs-domains", "docs-ssl-certificates"].includes(table) ? { archived: { ne: true } } : {}),
        });
      }
    } finally { Object.defineProperty(window, "matchMedia", { configurable: true, value: originalMatchMedia }); }
  });

  it("collapses the application navigation for scoped document workspaces and allows expansion", async () => {
    mocks.query.mockImplementation(async (table: string) => response(table));
    mocks.subscribe.mockReturnValue(vi.fn());
    const originalMatchMedia = window.matchMedia;
    Object.defineProperty(window, "matchMedia", { configurable: true, value: () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }) });
    try {
      render(<MemoryRouter initialEntries={["/org/org-a/documents/doc-1"]}><Sidebar isMobileMenuOpen={false} setIsMobileMenuOpen={vi.fn()} onSearchClick={vi.fn()} /></MemoryRouter>);
      await screen.findByRole("link", { name: "Documents" });
      expect(document.querySelector("aside")).toHaveAttribute("data-collapsed", "true");
      fireEvent.click(screen.getByRole("button", { name: "Expand sidebar" }));
      expect(document.querySelector("aside")).not.toHaveAttribute("data-collapsed");
      expect(localStorage.getItem("bifrost-docs-sidebar-collapsed")).toBeNull();
    } finally { Object.defineProperty(window, "matchMedia", { configurable: true, value: originalMatchMedia }); }
  });

  it.each([
    ["/org/org-a/browse", true],
    ["/org/org-a/browse?type=documents", true],
    ["/org/org-a/browse?type=unknown", true],
    ["/browse?type=documents", true],
    ["/org/org-a/browse?type=passwords", false],
    ["/org/org-a/browse?type=document-folders", false],
  ])("matches the folder workspace navigation on %s", async (route, collapsed) => {
    mocks.query.mockImplementation(async (table: string) => response(table));
    mocks.subscribe.mockReturnValue(vi.fn());
    const originalMatchMedia = window.matchMedia;
    Object.defineProperty(window, "matchMedia", { configurable: true, value: () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }) });
    try {
      render(<MemoryRouter initialEntries={[route]}><Sidebar isMobileMenuOpen={false} setIsMobileMenuOpen={vi.fn()} onSearchClick={vi.fn()} /></MemoryRouter>);
      await screen.findByRole("link", { name: "Documents" });
      expect(document.querySelector("aside")?.getAttribute("data-collapsed") === "true").toBe(collapsed);
      if (collapsed) {
        fireEvent.click(screen.getByRole("button", { name: "Expand sidebar" }));
        expect(document.querySelector("aside")).not.toHaveAttribute("data-collapsed");
        expect(localStorage.getItem("bifrost-docs-sidebar-collapsed")).toBeNull();
      }
    } finally { Object.defineProperty(window, "matchMedia", { configurable: true, value: originalMatchMedia }); }
  });

  it("keeps mobile application navigation labelled even in a document workspace", async () => {
    mocks.query.mockImplementation(async (table: string) => response(table));
    mocks.subscribe.mockReturnValue(vi.fn());
    const originalMatchMedia = window.matchMedia;
    Object.defineProperty(window, "matchMedia", { configurable: true, value: () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }) });
    try {
      render(<MemoryRouter initialEntries={["/org/org-a/documents/doc-1"]}><Sidebar isMobileMenuOpen setIsMobileMenuOpen={vi.fn()} onSearchClick={vi.fn()} /></MemoryRouter>);
      await screen.findByRole("link", { name: "Documents" });
      expect(document.querySelector("aside")).not.toHaveAttribute("data-collapsed");
      expect(screen.getByRole("link", { name: "Documents" })).toHaveTextContent("Documents");
    } finally { Object.defineProperty(window, "matchMedia", { configurable: true, value: originalMatchMedia }); }
  });

  it.each([
    ["/org/org-a/browse", "org-a"],
    ["/org/org-a/browse?type=documents&q=guide", "org-a"],
    ["/org/org-a/browse?type=unknown", "org-a"],
    ["/browse?type=documents", "org-a"],
    ["/browse", ""],
  ])("marks Documents current when the catalog displays documents on %s", async (route, organizationId) => {
    mocks.organizationId = organizationId;
    mocks.query.mockImplementation(async (table: string) => response(table));
    mocks.subscribe.mockReturnValue(vi.fn());
    const originalMatchMedia = window.matchMedia;
    Object.defineProperty(window, "matchMedia", { configurable: true, value: () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }) });
    try {
      render(<MemoryRouter initialEntries={[route]}><Sidebar isMobileMenuOpen={false} setIsMobileMenuOpen={vi.fn()} onSearchClick={vi.fn()} /></MemoryRouter>);
      const documents = await screen.findByRole("link", { name: "Documents" });
      expect(documents).toHaveAttribute("aria-current", "page");
      expect(documents).toHaveAttribute("data-active", "true");
      expect(document.querySelectorAll('[data-sidebar-nav-item][aria-current="page"]')).toHaveLength(1);
    } finally { Object.defineProperty(window, "matchMedia", { configurable: true, value: originalMatchMedia }); }
  });

  it("marks Documents current in the mobile catalog navigation without highlighting other catalogs", async () => {
    mocks.query.mockImplementation(async (table: string) => response(table));
    mocks.subscribe.mockReturnValue(vi.fn());
    const originalMatchMedia = window.matchMedia;
    Object.defineProperty(window, "matchMedia", { configurable: true, value: () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }) });
    try {
      const view = render(<MemoryRouter initialEntries={["/org/org-a/browse"]}><Sidebar isMobileMenuOpen setIsMobileMenuOpen={vi.fn()} onSearchClick={vi.fn()} /></MemoryRouter>);
      expect(await screen.findByRole("link", { name: "Documents" })).toHaveAttribute("aria-current", "page");
      view.unmount();
      render(<MemoryRouter initialEntries={["/org/org-a/browse?type=passwords"]}><Sidebar isMobileMenuOpen setIsMobileMenuOpen={vi.fn()} onSearchClick={vi.fn()} /></MemoryRouter>);
      expect(await screen.findByRole("link", { name: "Documents" })).not.toHaveAttribute("aria-current");
      expect(screen.getByRole("link", { name: "Documents" })).not.toHaveAttribute("data-active");
    } finally { Object.defineProperty(window, "matchMedia", { configurable: true, value: originalMatchMedia }); }
  });

  it("subscribes by canonical scoped UUIDs and refetches after an external change", async () => {
    let assetEvent!: (event: { type: string }) => void;
    mocks.query.mockImplementation(async (table: string) => response(table));
    mocks.subscribe.mockImplementation((tableId, _filter, onEvent) => {
      if (tableId === "asset-types-uuid") assetEvent = onEvent;
      return vi.fn();
    });
    const originalMatchMedia = window.matchMedia;
    Object.defineProperty(window, "matchMedia", { configurable: true, value: () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }) });
    render(<MemoryRouter><Sidebar isMobileMenuOpen={false} setIsMobileMenuOpen={vi.fn()} onSearchClick={vi.fn()} /></MemoryRouter>);

    await waitFor(() => expect(mocks.subscribe).toHaveBeenCalledWith("asset-types-uuid", { eq: [{ row: "organization_id" }, "org-a"] }, expect.any(Function), expect.any(Function)));
    const initialCalls = mocks.query.mock.calls.length;
    assetEvent({ type: "document_change" });
    await waitFor(() => expect(mocks.query.mock.calls.length).toBeGreaterThan(initialCalls));
    Object.defineProperty(window, "matchMedia", { configurable: true, value: originalMatchMedia });
  });
  it("lists one global navigation item for visible copies of the same imported type", async () => {
    mocks.organizationId = "";
    mocks.query.mockImplementation(async (table: string) => table === "docs-flexible-asset-types"
      ? { table_id: "asset-types-uuid", documents: [
        { id: "built-in", data: { name: "Configurations", builtin_kind: "configurations" } },
        { id: "type-a", data: { name: "Endpoints", source_system: "itglue", source_id: "source-type", organization_id: "org-a" } },
        { id: "type-b", data: { name: "Endpoints", source_system: "itglue", source_id: "source-type", organization_id: "org-b" } },
      ], total: 3 }
      : response(table));
    mocks.subscribe.mockReturnValue(vi.fn());
    const originalMatchMedia = window.matchMedia;
    Object.defineProperty(window, "matchMedia", { configurable: true, value: () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }) });
    render(<MemoryRouter><Sidebar isMobileMenuOpen={false} setIsMobileMenuOpen={vi.fn()} onSearchClick={vi.fn()} /></MemoryRouter>);

    await waitFor(() => expect(screen.getAllByRole("link", { name: "Endpoints" })).toHaveLength(1));
    expect(screen.getByRole("link", { name: "Endpoints" })).toHaveAttribute("href", "/global/assets/type-a");
    expect(screen.getByRole("link", { name: "Configurations" })).toHaveAttribute("href", "/global/assets/built-in");
    const order = screen.getAllByRole("link").map((link) => link.getAttribute("aria-label"));
    expect(order.indexOf("Configurations")).toBeGreaterThan(order.indexOf("SSL certificates"));
    Object.defineProperty(window, "matchMedia", { configurable: true, value: originalMatchMedia });
  });

  it("uses an in-flow full-width sidebar inside the mobile dialog", async () => {
    mocks.query.mockImplementation(async (table: string) => response(table));
    mocks.subscribe.mockReturnValue(vi.fn());
    const originalMatchMedia = window.matchMedia;
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
    });
    render(<MemoryRouter><Sidebar isMobileMenuOpen setIsMobileMenuOpen={vi.fn()} onSearchClick={vi.fn()} /></MemoryRouter>);

    await waitFor(() => expect(document.querySelector("aside")).not.toBeNull());
    const sidebar = document.querySelector("aside") as HTMLElement;
    expect(sidebar).toHaveClass("docs-shell__sidebar", "docs-shell__sidebar--dialog");
    expect(sidebar).not.toHaveClass("fixed", "w-64");
    Object.defineProperty(window, "matchMedia", { configurable: true, value: originalMatchMedia });
  });

  it("keeps verified navigation usable while a same-scope realtime refresh is pending", async () => {
    let assetEvent!: (event: { type: string }) => void;
    let deferTypeRefresh = false;
    let resolveTypeRefresh!: (value: ReturnType<typeof response>) => void;
    mocks.query.mockImplementation((table: string) => {
      if (table === "docs-flexible-asset-types" && deferTypeRefresh) {
        return new Promise((resolve) => { resolveTypeRefresh = resolve; });
      }
      return Promise.resolve(response(table));
    });
    mocks.subscribe.mockImplementation((tableId, _filter, onEvent) => {
      if (tableId === "asset-types-uuid") assetEvent = onEvent;
      return vi.fn();
    });
    const originalMatchMedia = window.matchMedia;
    Object.defineProperty(window, "matchMedia", { configurable: true, value: () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }) });
    render(<MemoryRouter><Sidebar isMobileMenuOpen={false} setIsMobileMenuOpen={vi.fn()} onSearchClick={vi.fn()} /></MemoryRouter>);

    await screen.findByRole("link", { name: "Endpoints" });
    deferTypeRefresh = true;
    assetEvent({ type: "document_change" });
    await waitFor(() => expect(resolveTypeRefresh).toBeTypeOf("function"), { timeout: 1000 });
    expect(screen.getByRole("link", { name: "Endpoints" })).toBeVisible();
    resolveTypeRefresh(response("docs-flexible-asset-types"));
    Object.defineProperty(window, "matchMedia", { configurable: true, value: originalMatchMedia });
  });

  it("shares scoped count requests between the sidebar and organization home", async () => {
    mocks.query.mockResolvedValue({ documents: [], total: 3 });
    mocks.subscribe.mockReturnValue(vi.fn());
    render(<MemoryRouter><Sidebar isMobileMenuOpen={false} setIsMobileMenuOpen={vi.fn()} onSearchClick={vi.fn()} /><OrgHomePage /></MemoryRouter>);
    const tiles = await screen.findByRole("navigation", { name: "Record types" });
    await waitFor(() => expect(within(tiles).getAllByText("3")).toHaveLength(6));
    await screen.findByRole("navigation", { name: "Documentation navigation" });
    for (const table of ["docs-documents", "docs-locations", "docs-domains", "docs-ssl-certificates", "docs-passwords"]) {
      const reads = mocks.query.mock.calls.filter(([name, q]) => name === table && q.limit === 1 && q.where.organization_id === "org-a");
      expect(reads, table).toHaveLength(1);
      expect(reads[0][1].where.is_enabled).toEqual({ ne: false });
      if (table !== "docs-locations") expect(reads[0][1].where.archived).toEqual({ ne: true });
    }
    expect(mocks.query).toHaveBeenCalledWith("docs-documents", expect.objectContaining({ limit: 8, skip_count: true }));
  });

  it("makes type links usable while badge counts are outstanding", async () => {
    let resolveCount!: (value: ReturnType<typeof response>) => void;
    mocks.query.mockImplementation((table: string) => table === "docs-assets"
      ? new Promise(resolve => { resolveCount = resolve; })
      : Promise.resolve(response(table)));
    mocks.subscribe.mockReturnValue(vi.fn());
    const original = window.matchMedia;
    Object.defineProperty(window, "matchMedia", { configurable: true, value: () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }) });
    try {
      render(<MemoryRouter><Sidebar isMobileMenuOpen={false} setIsMobileMenuOpen={vi.fn()} onSearchClick={vi.fn()} /></MemoryRouter>);
      const link = await screen.findByRole("link", { name: "Endpoints" });
      expect(link.querySelector(".tabular-nums")).toBeNull();
      resolveCount(response("docs-assets"));
      await waitFor(() => expect(link.querySelector(".tabular-nums")).toHaveTextContent("2"));
    } finally { Object.defineProperty(window, "matchMedia", { configurable: true, value: original }); }
  });

  it("shows enabled record counts for custom assets like every other entry", async () => {
    mocks.query.mockImplementation(async (table: string) => table === "docs-assets"
      ? { table_id: "assets-uuid", documents: [], total: 7 }
      : response(table));
    mocks.subscribe.mockReturnValue(vi.fn());
    const originalMatchMedia = window.matchMedia;
    Object.defineProperty(window, "matchMedia", { configurable: true, value: () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }) });
    try {
      render(<MemoryRouter><Sidebar isMobileMenuOpen={false} setIsMobileMenuOpen={vi.fn()} onSearchClick={vi.fn()} /></MemoryRouter>);
      await waitFor(() => expect(screen.getByRole("link", { name: "Endpoints" }).querySelector(".tabular-nums")).toHaveTextContent("7"));
      expect(screen.getByRole("link", { name: "Endpoints" }).querySelector(".tabular-nums")).toHaveAttribute("title", "7 enabled records");
      expect(screen.getByRole("button", { name: /Custom Assets/ }).querySelector(".tabular-nums")).toHaveTextContent("7");
      expect(mocks.query).toHaveBeenCalledWith("docs-assets", { limit: 1, where: { is_enabled: { ne: false }, organization_id: "org-a", flexible_asset_type_id: { in: ["type-1"] } } });
      // Counted tables join the realtime subscription so the badge stays current.
      await waitFor(() => expect(mocks.subscribe).toHaveBeenCalledWith("assets-uuid", expect.anything(), expect.any(Function), expect.any(Function)));
    } finally { Object.defineProperty(window, "matchMedia", { configurable: true, value: originalMatchMedia }); }
  });

  it("no longer lists administration links in the sidebar", async () => {
    mocks.query.mockImplementation(async (table: string) => response(table));
    mocks.subscribe.mockReturnValue(vi.fn());
    const originalMatchMedia = window.matchMedia;
    Object.defineProperty(window, "matchMedia", { configurable: true, value: () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }) });
    try {
      render(<MemoryRouter><Sidebar isMobileMenuOpen={false} setIsMobileMenuOpen={vi.fn()} onSearchClick={vi.fn()} /></MemoryRouter>);
      await screen.findByRole("link", { name: "Endpoints" });
      for (const name of ["Administration", "Data operations", "Configuration taxonomy", "Settings", "Runbook", "Audit Trail", "Exports"]) expect(screen.queryByText(name)).not.toBeInTheDocument();
    } finally { Object.defineProperty(window, "matchMedia", { configurable: true, value: originalMatchMedia }); }
  });
});
