import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SearchDialog } from "./SearchDialog";
import { clearDataCache } from "@/lib/data";
const mocks = vi.hoisted(() => ({ query: vi.fn(), scope: { organizationId: "org-1", mode: { kind: "fixed" as "fixed" | "picker" }, organizations: [{ id: "org-1", name: "Northern Star" }] } }));
vi.mock("bifrost", () => ({ tables: { query: mocks.query } }));
vi.mock("./useDocsOrganizations", () => ({ useDocsOrganizations: () => mocks.scope }));
afterEach(cleanup);
beforeEach(() => { clearDataCache(); mocks.scope.mode.kind = "fixed"; mocks.query.mockReset().mockImplementation(async (table, params) => table === "docs-documents" && params.where.content ? { documents: [{ id: "doc-1", data: { name: "Runbook", organization_id: "org-1", content: "<p>Find printer setup</p>" } }], total: 1 } : { documents: [], total: 0 }); });
function openSearch() { render(<MemoryRouter><SearchDialog open onOpenChange={vi.fn()} /></MemoryRouter>); fireEvent.change(screen.getByLabelText("Search query"), { target: { value: "printer" } }); }
describe("catalog search", () => {
 it("finds body-only matches, groups them, and scopes every fixed-tenant query", async () => {
  openSearch(); const link = await screen.findByRole("link", { name: "Runbook Northern Star" });
  expect(link).toHaveAttribute("href", "/org/org-1/documents/doc-1");
  expect(mocks.query.mock.calls.every(([, params]) => params.where.organization_id === "org-1")).toBe(true);
  expect(mocks.query.mock.calls.filter(([table]) => table === "docs-passwords").every(([, params]) => !params.where.password && !params.where.value)).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Preview Runbook" }));
  expect(screen.getByText("Find printer setup")).toBeInTheDocument();
 });
 it("allows provider global search without carrying the prior tenant filter", async () => {
  mocks.scope.mode.kind = "picker"; openSearch();
  fireEvent.click(screen.getByRole("button", { name: "Northern Star" }));
  await waitFor(() => expect(mocks.query).toHaveBeenCalled());
  expect(mocks.query.mock.calls.every(([, params]) => params.where.organization_id === undefined)).toBe(true);
 });
 it("reports a failed resource query without pretending there are no records", async () => {
  mocks.query.mockRejectedValue(new Error("Disconnected")); openSearch();
  expect(await screen.findByText("Some results could not load")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
  expect(screen.queryByText("No matching records.")).not.toBeInTheDocument();
 });
});

it("uses a fixed relationship scope and excludes the source and foreign records", async () => {
  mocks.scope.mode.kind = "picker";
  mocks.query.mockImplementation(async (table: string) => table === "docs-documents" ? { documents: [
    { id: "source", data: { name: "Source record", organization_id: "org-1" } },
    { id: "allowed", data: { name: "Named target", organization_id: "org-1", source_id: "source-allowed" } },
    { id: "foreign", data: { name: "Other organization", organization_id: "org-2" } },
  ], total: 3 } : { documents: [], total: 0 });
  const select = vi.fn();
  render(<MemoryRouter><SearchDialog open onOpenChange={vi.fn()} organizationScope="org-1" excludedRecord={{ id: "source", kind: "documents" }} onSelect={select} /></MemoryRouter>);
  fireEvent.change(screen.getByLabelText("Search query"), { target: { value: "Named" } });
  const target = await screen.findByRole("button", { name: "Link Named target" });
  expect(screen.queryByRole("button", { name: "Link Source record" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Link Other organization" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "All organizations" })).not.toBeInTheDocument();
  fireEvent.click(target);
  await waitFor(() => expect(select).toHaveBeenCalledWith(expect.objectContaining({ id: "allowed", sourceId: "source-allowed", organizationId: "org-1" })));
  expect(mocks.query.mock.calls.every(([, params]) => params.where.organization_id === "org-1")).toBe(true);
});

it("keeps a failed link selection open and available for retry", async () => {
  const select = vi.fn().mockRejectedValue(new Error("Disconnected"));
  const close = vi.fn();
  render(<MemoryRouter><SearchDialog open onOpenChange={close} organizationScope="org-1" onSelect={select} /></MemoryRouter>);
  fireEvent.change(screen.getByLabelText("Search query"), { target: { value: "printer" } });
  fireEvent.click(await screen.findByRole("button", { name: "Link Runbook" }));
  expect(await screen.findByText("Could not link record")).toBeVisible();
  expect(close).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Link Runbook" })).toBeEnabled();
});

it.each(["agent_version", "Agent version", "8.1.2"])("searches integration fields for %s in the current organization", async term => {
  mocks.query.mockImplementation(async (table, { where }) => {
    const search = "ninjaone\nNinjaOne\nagent_version · Agent version: 8.1.2";
    if (table !== "docs-assets" || !search.includes(where.integration_card_search?.contains)) return { documents: [], total: 0 };
    return { documents: [{ id: "pc", data: { name: "Laptop", organization_id: "org-1", integration_card_search: search } }], total: 1 };
  });
  render(<MemoryRouter><SearchDialog open onOpenChange={vi.fn()} /></MemoryRouter>);
  fireEvent.change(screen.getByLabelText("Search query"), { target: { value: term } });
  expect(await screen.findByRole("link", { name: "Laptop Northern Star" })).toHaveAttribute("href", "/org/org-1/flexible-assets/pc");
  fireEvent.click(screen.getByRole("button", { name: "Preview Laptop" }));
  expect(screen.getByText("agent_version · Agent version: 8.1.2")).toBeVisible();
  expect(mocks.query.mock.calls.filter(([, params]) => params.where.integration_card_search)).toHaveLength(1);
  expect(mocks.query.mock.calls.every(([, params]) => params.where.organization_id === "org-1")).toBe(true);
});

it("skips totals and still pages past a full preview of disabled matches", async () => {
  mocks.query.mockImplementation(async (table, { where, offset, limit }) => {
    if (table !== "docs-assets" || !where.integration_card_search) return { documents: [], total: -1 };
    const documents = offset === 0
      ? Array.from({ length: limit }, (_, i) => ({ id: String(i), data: { organization_id: "org-1", is_enabled: false } }))
      : [{ id: "active", data: { name: "Active printer", organization_id: "org-1" } }];
    return { documents, total: -1 };
  });
  openSearch();
  expect(await screen.findByRole("link", { name: "Active printer Northern Star" })).toBeVisible();
  const calls = mocks.query.mock.calls.filter(([, options]) => options.where.integration_card_search);
  expect(calls.map(([, o]) => [o.offset, o.limit, o.skip_count])).toEqual([[0, 9, true], [9, 50, true]]);
});

it("loads more matches while scrolling and offers a button for the next page", async () => {
  const documents = Array.from({ length: 20 }, (_, index) => ({ id: `doc-${index}`, data: { name: `Printer ${String(index).padStart(2, "0")}`, organization_id: "org-1" } }));
  mocks.query.mockImplementation(async (table, { where, limit, offset }) => ({
    documents: table === "docs-documents" && where.name ? documents.slice(offset, offset + limit) : [],
  }));
  const select = vi.fn();
  render(<MemoryRouter><SearchDialog open onOpenChange={vi.fn()} organizationScope="org-1" onSelect={select} /></MemoryRouter>);
  fireEvent.click(screen.getByRole("button", { name: "Documents" }));
  fireEvent.change(screen.getByLabelText("Search query"), { target: { value: "printer" } });
  const list = await screen.findByLabelText("Search results");
  Object.defineProperties(list, { clientHeight: { value: 240 }, scrollHeight: { value: 400 } });
  list.scrollTop = 160;
  fireEvent.scroll(list);
  await screen.findByRole("button", { name: "Link Printer 15" });
  fireEvent.click(screen.getByRole("button", { name: "Show more results" }));
  fireEvent.click(await screen.findByRole("button", { name: "Link Printer 19" }));
  expect(select).toHaveBeenCalledWith(expect.objectContaining({ id: "doc-19" }));
  expect(screen.queryByRole("button", { name: "Show more results" })).not.toBeInTheDocument();
});
