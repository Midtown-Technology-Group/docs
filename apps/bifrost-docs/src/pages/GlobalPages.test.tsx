import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ query: vi.fn(), get: vi.fn(), subscribe: vi.fn(), organizationId: "" }));
vi.mock("bifrost", () => ({ tables: { query: mocks.query, get: mocks.get, subscribe: mocks.subscribe } }));
vi.mock("@/components/layout/useDocsOrganizations", () => ({ useDocsOrganizations: () => ({ organizationId: mocks.organizationId }) }));
vi.mock("@/components/layout/useOrgNameMap", () => ({ useOrgNameMap: () => ({ "org-a": "Organization A", "org-b": "Organization B" }) }));
vi.mock("@/components/bifrost/BfDataTable", () => ({ BfDataTable: ({ rows, caption }: { rows: Array<{ id: string }>; caption: string }) => <div aria-label="results">{caption}:{rows.map((row) => row.id).join(",")}</div> }));

import { CONFIGURATION_ASSET_TYPE_ID } from "@/lib/catalog";
import { GlobalKindPage, GlobalPage } from "./GlobalPages";

/** Count shown on a core tile or a typed count-list row, found by its visible name. */
function countOf(name: string) {
  return screen.getByRole("link", { name: new RegExp(name) }).querySelector(".home-tile__count, .count-list__count");
}

const config = { id: CONFIGURATION_ASSET_TYPE_ID, data: { name: "Configurations", fields: [] } };
const importedA = { id: "destination-a", data: { name: "Endpoints", source_system: "itglue", source_id: "source-type-7", organization_id: "org-a", fields: [] } };
const importedB = { id: "destination-b", data: { name: "Endpoints", source_system: "itglue", source_id: "source-type-7", organization_id: "org-b", fields: [] } };

function response(table: string) {
  if (table === "docs-flexible-asset-types") return { table_id: "types-uuid", documents: [config, importedA, importedB], total: 3 };
  if (table === "docs-assets") return { table_id: "assets-uuid", documents: [{ id: "asset", data: { name: "Router", organization_id: "org-b" } }], total: 7 };
  return { table_id: `${table}-uuid`, documents: [], total: 2 };
}

beforeEach(() => {
  mocks.query.mockImplementation(async (table: string) => response(table));
  mocks.get.mockResolvedValue({ table_id: "types-uuid", data: { fields: [] } });
  mocks.subscribe.mockReturnValue(vi.fn());
});
afterEach(() => { cleanup(); mocks.query.mockReset(); mocks.get.mockReset(); mocks.subscribe.mockReset(); mocks.organizationId = ""; });

describe("Global pages", () => {
  it.each(["", "org-a"])("counts enabled overview records with legacy defaults in scope %s", async (organizationId) => {
    mocks.organizationId = organizationId;
    const tables = ["docs-passwords", "docs-locations", "docs-documents", "docs-assets"];
    const expected = organizationId ? 2 : 3;
    mocks.query.mockImplementation(async (table: string, options: { where?: Record<string, unknown>; limit: number }) => {
      if (table === "docs-flexible-asset-types") {
        const documents = [config, importedA, importedB];
        return { table_id: "types-uuid", documents, total: documents.length };
      }
      if (!tables.includes(table)) return response(table);
      const rows = [
        { id: "active", data: { organization_id: "org-a", is_enabled: true, configuration_type_name: "Firewall", flexible_asset_type_id: "destination-a" } },
        { id: "legacy", data: { organization_id: "org-a", configuration_type_name: "Firewall", flexible_asset_type_id: "destination-a" } },
        { id: "disabled", data: { organization_id: "org-a", is_enabled: false, configuration_type_name: "Firewall", flexible_asset_type_id: "destination-a" } },
        { id: "other", data: { organization_id: "org-b", is_enabled: true, configuration_type_name: "Firewall", flexible_asset_type_id: "destination-b" } },
      ].filter(row => (!options.where?.organization_id || row.data.organization_id === options.where.organization_id)
        && ((options.where?.is_enabled as { ne?: boolean })?.ne !== false || row.data.is_enabled !== false));
      return { table_id: `${table}-uuid`, documents: rows.slice(0, options.limit), total: rows.length };
    });
    render(<MemoryRouter><GlobalPage /></MemoryRouter>);
    for (const name of ["Passwords", "Locations", "Documents", "Configurations", "Endpoints"]) {
      await waitFor(() => expect(countOf(name)).toHaveTextContent(new RegExp(`^${expected}$`)));
    }
    for (const [table, options] of mocks.query.mock.calls.filter(([table]) => tables.includes(table))) {
      expect(options.limit).toBe(1);
      expect(options.where).toMatchObject({ is_enabled: { ne: false } });
      if (organizationId) expect(options.where).toMatchObject({ organization_id: organizationId });
      if (table === "docs-assets") {
        expect(options.where.flexible_asset_type_id.in).toEqual(expect.arrayContaining([expect.any(String)]));
        expect(options.where).not.toHaveProperty("asset_kind");
      }
    }
  });

  it.each([
    ["/global/configurations", "docs-assets"],
    ["/global/locations", "docs-locations"],
    ["/global/assets/destination-a", "docs-assets"],
  ])("preserves the original inclusive global listing at %s", async (path, targetTable) => {
    mocks.query.mockImplementation(async (table: string) => table === targetTable
      ? { documents: [{ id: "disabled-record", data: { name: "Disabled record", is_enabled: false, organization_id: "org-a" } }], total: 1 }
      : response(table));
    render(<MemoryRouter initialEntries={[path]}><Routes><Route path="/global/assets/:typeId" element={<GlobalKindPage />} /><Route path="/global/:kind" element={<GlobalKindPage />} /></Routes></MemoryRouter>);
    await waitFor(() => expect(screen.getByLabelText("results")).toHaveTextContent("disabled-record"));
    for (const [, options] of mocks.query.mock.calls.filter(([table]) => table === targetTable)) expect(options.where?.is_enabled).toBeUndefined();
    expect(screen.queryByRole("switch", { name: "Show disabled" })).not.toBeInTheDocument();
  });

  it("keeps search, clear and compact refresh actions together without losing the query", async () => {
    render(<MemoryRouter initialEntries={["/global/documents"]}><Routes><Route path="/global/:kind" element={<GlobalKindPage />} /></Routes></MemoryRouter>);
    const search = await screen.findByRole("textbox", { name: "Search documents" });
    fireEvent.change(search, { target: { value: "runbook" } });
    await waitFor(() => expect(mocks.query).toHaveBeenCalledWith("docs-documents", expect.objectContaining({ where: expect.objectContaining({ name: { contains: "runbook" } }) })));
    const refresh = screen.getByRole("button", { name: "Refresh records" });
    expect(refresh).not.toHaveTextContent("Refresh");
    fireEvent.click(refresh);
    expect(search).toHaveValue("runbook");
    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect(search).toHaveValue("");
  });
  it("presents core record tiles that link to each global listing", async () => {
    render(<MemoryRouter><GlobalPage /></MemoryRouter>);

    expect(screen.getByRole("heading", { level: 1, name: "Global view" })).toBeInTheDocument();
    const tiles = screen.getByRole("navigation", { name: "Core records" });
    await waitFor(() => expect(within(tiles).getAllByRole("link").map(link => [link.querySelector(".home-tile__label")?.textContent, link.getAttribute("href"), link.querySelector(".home-tile__count")?.textContent])).toEqual([
      ["Passwords", "/global/passwords", "2"],
      ["Locations", "/global/locations", "2"],
      ["Documents", "/global/documents", "2"],
    ]));
  });

  it("shows a dash instead of zero when core counts cannot load", async () => {
    mocks.query.mockImplementation(async (table: string) => { if (table === "docs-passwords") throw new Error("Counts unavailable"); return response(table); });
    render(<MemoryRouter><GlobalPage /></MemoryRouter>);

    expect(await screen.findByText("Counts unavailable")).toBeInTheDocument();
    expect(countOf("Documents")).toHaveTextContent("—");
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
  });

  it("renders typed count lists and a single global entry for two imported copies", async () => {
    render(<MemoryRouter><GlobalPage /></MemoryRouter>);

    expect(screen.getByRole("heading", { level: 2, name: "Assets by type" })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("link", { name: /Endpoints/ })).toHaveAttribute("href", "/global/assets/destination-a"));
    expect(screen.getAllByRole("link", { name: /Endpoints/ })).toHaveLength(1);
    expect(countOf("Endpoints")).toHaveTextContent("7");
  });

  it("sorts types by count and tucks empty types behind a toggle", async () => {
    mocks.query.mockImplementation(async (table: string, options: { where?: Record<string, unknown> }) => {
      if (table === "docs-flexible-asset-types") return { table_id: "configuration-types-uuid", documents: ["Firewall", "Switch", "Printer"].map(name => ({ id: name, data: { name } })), total: 3 };
      if (table === "docs-assets") {
        const totals: Record<string, number> = { Firewall: 3, Switch: 9, Printer: 0 };
        return { table_id: "configurations-uuid", documents: [], total: totals[String((options.where?.flexible_asset_type_id as { in: string[] }).in[0])] ?? 0 };
      }
      return response(table);
    });
    render(<MemoryRouter><GlobalPage /></MemoryRouter>);

    const panel = (await screen.findByRole("link", { name: /Switch/ })).closest("section")!;
    expect(within(panel).getAllByRole("link").filter(link => link.closest(".count-list")).map(link => link.querySelector(".count-list__name")?.textContent)).toEqual(["Switch", "Firewall"]);
    expect(within(panel).queryByRole("link", { name: /Printer/ })).not.toBeInTheDocument();
    fireEvent.click(within(panel).getByRole("button", { name: "Show 1 empty type" }));
    expect(within(panel).getByRole("link", { name: /Printer/ })).toHaveClass("is-empty");
    fireEvent.click(within(panel).getByRole("button", { name: "Hide empty types" }));
    expect(within(panel).queryByRole("link", { name: /Printer/ })).not.toBeInTheDocument();
  });

  it("loads typed configuration totals without downloading every configuration record", async () => {
    mocks.query.mockImplementation(async (table: string, options: Record<string, unknown>) => {
      if (table === "docs-flexible-asset-types") return { table_id: "configuration-types-uuid", documents: [{ id: "configuration-type", data: { name: "Firewall" } }], total: 1 };
      if (table === "docs-assets") {
        const where = options.where as Record<string, unknown> | undefined;
        if (options.limit === 1 && (where?.flexible_asset_type_id as { in: string[] }).in[0] === "configuration-type") return { table_id: "configurations-uuid", documents: [], total: 12500 };
        throw new Error("Detailed configuration payload exceeds the request budget");
      }
      return response(table);
    });
    render(<MemoryRouter><GlobalPage /></MemoryRouter>);

    expect(await screen.findByRole("link", { name: /Firewall/ })).toHaveTextContent("12,500");
    expect(screen.queryByText(/Detailed configuration payload/)).not.toBeInTheDocument();
  });

  it("keeps verified type card links usable while a realtime refresh is pending", async () => {
    render(<MemoryRouter><GlobalPage /></MemoryRouter>);
    expect(await screen.findByRole("link", { name: /Endpoints/ })).toBeInTheDocument();
    await waitFor(() => expect(mocks.subscribe.mock.calls.some(([id]) => id === "types-uuid")).toBe(true));
    let release: ((value: ReturnType<typeof response>) => void) | undefined;
    mocks.query.mockImplementation(async (table: string) => table === "docs-flexible-asset-types" ? new Promise((resolve) => { release = resolve; }) : response(table));
    const subscription = mocks.subscribe.mock.calls.find(([id]) => id === "types-uuid");
    act(() => subscription?.[2]({ type: "document_change" }));
    await waitFor(() => expect(release).toBeDefined());

    expect(screen.getByRole("link", { name: /Endpoints/ })).toBeInTheDocument();
    await act(async () => release?.(response("docs-flexible-asset-types")));
  });

  it("shows a pending state when retrying a failed type snapshot", async () => {
    mocks.query.mockImplementation(async (table: string) => {
      if (table === "docs-flexible-asset-types") throw new Error("Type directory unavailable");
      return response(table);
    });
    render(<MemoryRouter><GlobalPage /></MemoryRouter>);
    await screen.findByText("Type directory unavailable");
    let release: ((value: ReturnType<typeof response>) => void) | undefined;
    mocks.query.mockImplementation(async (table: string) => table === "docs-flexible-asset-types" ? new Promise((resolve) => { release = resolve; }) : response(table));
    act(() => screen.getByRole("button", { name: "Retry" }).click());
    await waitFor(() => expect(release).toBeDefined());

    expect(screen.queryByText("No asset types are available in this scope.")).not.toBeInTheDocument();
    await act(async () => release?.(response("docs-flexible-asset-types")));
    expect(await screen.findByRole("link", { name: /Endpoints/ })).toBeInTheDocument();
  });

  it("renders valid Global error alerts with retry controls", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      mocks.query.mockImplementation(async (table: string) => {
        if (table === "docs-flexible-asset-types") throw new Error("Type directory unavailable");
        return response(table);
      });
      render(<MemoryRouter><GlobalPage /></MemoryRouter>);
      await screen.findByText("Type directory unavailable");

      expect(errors).not.toHaveBeenCalled();
    } finally {
      errors.mockRestore();
    }
  });

  it("filters a global asset route across every matching imported destination type", async () => {
    render(<MemoryRouter initialEntries={["/global/assets/destination-b"]}><Routes><Route path="/global/assets/:typeId" element={<GlobalKindPage />} /></Routes></MemoryRouter>);

    await waitFor(() => expect(mocks.query).toHaveBeenCalledWith("docs-assets", expect.objectContaining({ where: expect.objectContaining({ flexible_asset_type_id: { in: ["destination-a", "destination-b"] } }) })));
  });

  it("resolves the legacy configuration URL through the ordinary type filter", async () => {
    render(<MemoryRouter initialEntries={["/global/configurations?type=Firewall"]}><Routes><Route path="/global/:kind" element={<GlobalKindPage />} /></Routes></MemoryRouter>);

    await waitFor(() => expect(mocks.query).toHaveBeenCalledWith("docs-assets", expect.objectContaining({ where: expect.objectContaining({ flexible_asset_type_id: { in: [CONFIGURATION_ASSET_TYPE_ID] } }) })));
    expect(screen.getByRole("heading", { name: "Configurations" })).toBeInTheDocument();
  });
});
