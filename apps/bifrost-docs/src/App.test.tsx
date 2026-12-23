import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, useNavigate } from "react-router-dom";
import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  viewer: { is_superuser: false, roles: [] as string[] },
  mutate: vi.fn(),
  query: vi.fn(),
  get: vi.fn(),
  insert: vi.fn(),
  update: vi.fn(),
  delete: vi.fn(),
  subscribe: vi.fn(),
  unsubscribe: vi.fn(),
  download: vi.fn(),
  upload: vi.fn(),
  workflowQuery: vi.fn(),
  index: vi.fn(),
}));

vi.mock("bifrost", async () => ({
  BifrostHeader: ({ title, action, logo, nav }: { title: string; action: React.ReactNode; logo?: string | null; nav?: { items: Array<{ label: string; to: string }>; link: React.ComponentType<{ to: string; children: React.ReactNode }> } }) => <header data-logo={logo === null ? "none" : "default"}><h1>{title}</h1>{nav?.items.map((item) => <nav.link key={item.to} to={item.to}>{item.label}</nav.link>)}{action}</header>,
  FileAccessDeniedError: class FileAccessDeniedError extends Error {},
  FilePolicyError: class FilePolicyError extends Error {},
  TableAccessDeniedError: class TableAccessDeniedError extends Error {},
  files: { download: mocks.download, upload: mocks.upload, delete: vi.fn() },
  tables: { query: (await import("@/test-index")).withIndexReads((...args) => mocks.query(...args), organizationId => mocks.index({ organization_id: organizationId })), get: (table: string, id: string, ...args: unknown[]) => table === "docs-flexible-asset-types" && id === CONFIGURATION_ASSET_TYPE_ID ? Promise.resolve(configurationType) : mocks.get(table, id, ...args), insert: mocks.insert, update: mocks.update, delete: mocks.delete, subscribe: mocks.subscribe },
  useBifrostContext: () => ({ authedFetch: vi.fn().mockResolvedValue({ ok: true, json: async () => mocks.viewer }) }),
  useWorkflowMutation: (reference: string) => ({ loading: false, mutate: reference === "functions/catalog.py::docs_list_organizations"
    ? async () => ({ caller_mode: "picker", own_organization_id: null, organizations: [{ id: "org-1", name: "Northern Star" }] })
    : reference === "functions/navigation.py::docs_navigation"
      ? async () => ({ sections: [{ id: "core", name: "Core", items: ["passwords","locations","documents","domains","ssl-certificates"] }], unsectioned: [], can_edit: true })
    : reference === "functions/upgrade.py::docs_upgrade_status" || reference === "functions/upgrade.py::docs_run_upgrade"
      ? async () => ({ state: "complete", can_run: false, phase: "", processed: 0, total: 0 })
    : (values: unknown) => mocks.mutate(reference, values) }),
  useWorkflowQuery: (reference: string, params: unknown) => mocks.workflowQuery(reference, params),
}));

vi.mock("./components/bifrost/BfDialog", () => ({
  BfDialog: ({ open, onOpenChange, title, description, children, footer }: { open: boolean; onOpenChange: (open: boolean) => void; title: string; description?: string; children: React.ReactNode; footer?: React.ReactNode }) => open ? <dialog open aria-label={title} onCancel={event => { event.preventDefault(); onOpenChange(false); }}><h2>{title}</h2>{description ? <p>{description}</p> : null}{children}{footer}</dialog> : null,
}));

import App from "./App";
import { CONFIGURATION_ASSET_TYPE_ID } from "./lib/catalog";

const configurationType = { id: CONFIGURATION_ASSET_TYPE_ID, data: { name: "Configurations", active: true, source_system: "bifrost",
  fields: Object.entries({ asset_tag: "Asset tag", ip_address: "IP address", mac_address: "MAC address", notes: "Notes", configuration_type_name: "Type", configuration_status_name: "Status" })
    .map(([key, name]) => ({ key, name, type: key === "notes" ? "textbox" : "text", show_in_list: true })) } };

const draft = { id: "document-1", data: { name: "Draft runbook", content: "Draft content", source_system: "bifrost", status: "draft", organization_id: "org-1", restricted: false } };

function renderApp(path: string) {
  return render(<MemoryRouter initialEntries={[path]}><App /></MemoryRouter>);
}

function RouteChange({ to }: { to: string | null }) {
  const navigate = useNavigate();
  useEffect(() => { if (to) navigate(to); }, [navigate, to]);
  return null;
}

/** Drive the document reader's measured width (jsdom reports 0, which falls back to window.innerWidth). */
function readerResize() {
  const observers = new Map<Element, (entries: Array<{ contentRect: { width: number } }>) => void>();
  vi.stubGlobal("ResizeObserver", class {
    private nodes = new Set<Element>();
    constructor(private callback: (entries: Array<{ contentRect: { width: number } }>) => void) {}
    observe(node: Element) { this.nodes.add(node); observers.set(node, this.callback); }
    disconnect() { this.nodes.forEach(node => observers.delete(node)); }
  });
  return (width: number) => act(() => {
    for (const [node, callback] of observers) {
      if (node.classList.contains("wiki-doc")) callback([{ contentRect: { width } }]);
    }
  });
}

/** Supporting panels render as titled sections in the rail (wide) or appendix (narrow). */
function panel(title: "Attachments" | "Related items") {
  return screen.getByRole("heading", { level: 2, name: title }).closest("section") as HTMLElement;
}
async function findPanel(title: "Attachments" | "Related items") {
  return (await screen.findByRole("heading", { level: 2, name: title })).closest("section") as HTMLElement;
}
function readerRegion() {
  return document.querySelector(".wiki-doc") as HTMLElement;
}

describe("Bifrost Docs write access and confirmations", () => {
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    mocks.viewer = { is_superuser: false, roles: [] };
    mocks.mutate.mockReset().mockResolvedValue({});
    mocks.query.mockReset().mockResolvedValue({ documents: [], total: 0 });
    mocks.get.mockReset().mockResolvedValue(draft);
    mocks.insert.mockReset().mockResolvedValue({ id: "new-record" });
    mocks.update.mockReset().mockResolvedValue({});
    mocks.delete.mockReset().mockResolvedValue({});
    mocks.subscribe.mockReset().mockReturnValue(mocks.unsubscribe);
    mocks.unsubscribe.mockReset();
    mocks.download.mockReset();
    mocks.upload.mockReset().mockResolvedValue({});
    mocks.workflowQuery.mockReset().mockReturnValue({ data: undefined, loading: false, error: null, refresh: vi.fn() });
    mocks.index.mockReset().mockImplementation(async (values: { organization_id: string }) => ({ organization_id: values.organization_id, folders: [], documents: [] }));
  });

  it("resolves inline references under the document scope and deduplicates related items", async () => {
    const chip = '<span data-docs-record="locations:site">Old name</span>';
    const content = `<p>${chip} and ${chip} <span data-docs-record="locations:foreign">Hidden</span></p>`;
    mocks.get.mockImplementation(async (table: string, id: string) => table === "docs-documents"
      ? { ...draft, data: { ...draft.data, content } }
      : { id, data: { organization_id: id === "site" ? "org-1" : "org-2", name: id === "site" ? "New office" : "Foreign office" } });
    renderApp("/org/org-1/documents/document-1");
    await waitFor(() => expect(screen.getAllByRole("button", { name: "New office" })).toHaveLength(3));
    expect(screen.queryByText("Old name")).toBeNull();
    expect(screen.queryByText("Foreign office")).toBeNull();
    expect(screen.getAllByText("Record unavailable")).toHaveLength(2);
    fireEvent.click(screen.getAllByRole("button", { name: "New office" })[0]);
    expect(await screen.findByRole("link", { name: "Open record" })).toHaveAttribute("href", "/org/org-1/locations/site");
    expect(mocks.insert).not.toHaveBeenCalled();
  });

  it.each(["/personal", "/personal/profile", "/admin", "/admin/users"])("keeps the original settings redirect for %s", async path => {
    mocks.viewer = { is_superuser: true, roles: [] };
    renderApp(path);
    expect(await screen.findByRole("heading", { name: "Settings" })).toBeVisible();
    expect(await screen.findByRole("heading", { name: "Customer default" })).toBeVisible();
    expect(mocks.insert).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("routes administrators from the header to the Administration page", async () => {
    mocks.viewer = { is_superuser: false, roles: ["Bifrost Docs Administrator"] };
    renderApp("/administration");
    expect(await screen.findByRole("heading", { name: "Administration" })).toBeVisible();
    expect(screen.getByRole("link", { name: "Administration" })).toHaveAttribute("aria-current", "page");
    expect(await screen.findByRole("link", { name: /Data operations/ })).toHaveAttribute("href", "/migration");
  });

  it("keeps the Administration page and header link from non-administrators", async () => {
    mocks.viewer = { is_superuser: false, roles: ["Bifrost Docs Editor"] };
    renderApp("/administration");
    expect(await screen.findByText("Administration is available to Bifrost Docs Administrators. You can still browse documentation.")).toBeVisible();
    expect(screen.queryByRole("link", { name: "Administration" })).not.toBeInTheDocument();
  });

  it("names every IT Glue organization that imports into a choice", async () => {
    mocks.viewer = { is_superuser: true, roles: [] };
    mocks.workflowQuery.mockImplementation((reference: string) => ({
      loading: false, error: null, refresh: vi.fn(),
      data: reference.endsWith("::docs_migration_preflight") ? {
        organizations: [{ bifrost_organization_id: "org-1", bifrost_organization_name: "Contoso", itglue_organization_name: "Contoso Ltd", merged_itglue_organizations: [{ id: "2", name: "Fabrikam" }] }],
        resource_types: ["documents"],
      } : undefined,
    }));
    renderApp("/migration");
    fireEvent.click(await screen.findByRole("combobox", { name: "Mapped Bifrost organizations" }));
    expect(await screen.findByText("Contoso Ltd + Fabrikam")).toBeVisible();
  });

  it("guides initial migration selection without reporting a validation error", async () => {
    mocks.viewer = { is_superuser: true, roles: [] };
    mocks.workflowQuery.mockImplementation((reference: string) => ({
      loading: false, error: null, refresh: vi.fn(),
      data: reference.endsWith("::docs_migration_preflight") ? {
        organizations: [{ bifrost_organization_id: "org-1", bifrost_organization_name: "Contoso", itglue_organization_name: "Contoso" }],
        resource_types: ["documents"],
      } : undefined,
    }));
    renderApp("/migration");
    await screen.findByRole("combobox", { name: "Mapped Bifrost organizations" });
    expect(screen.queryByText("A proof run requires exactly one mapped Bifrost organization.")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Review and start" })).toBeDisabled();
    expect(screen.getByText("Select one mapped organization for a proof run.")).toBeVisible();
  });

  it("explains checkpoint validation instead of showing a running retry as complete", async () => {
    mocks.viewer = { is_superuser: true, roles: [] };
    mocks.workflowQuery.mockImplementation((reference: string) => ({
      loading: false, error: null, refresh: vi.fn(),
      data: reference.endsWith("::docs_migration_status") ? {
        run: { id: "retry-run", status: "running", mode: "bulk", phase: "complete" },
        runs: [], counts: { succeeded: 10, pending: 1 }, failures: [], findings: [],
      } : undefined,
    }));
    renderApp("/migration");
    expect(await screen.findByText("Checking saved progress", { exact: true })).toBeVisible();
    expect(screen.queryByText("complete", { exact: true })).not.toBeInTheDocument();
  });

  it("lets administrators select a migration by scope and date without entering a run ID", async () => {
    mocks.viewer = { is_superuser: true, roles: [] };
    const refresh = vi.fn();
    mocks.workflowQuery.mockImplementation((reference: string) => ({
      loading: false, error: null, refresh,
      data: reference.endsWith("::docs_migration_status") ? {
        run: { id: "bulk-run", status: "completed_with_errors", mode: "bulk", phase: "complete" },
        runs: [
          { id: "verification-run", status: "completed", mode: "bulk", organization_count: 1, resource_count: 1, started_at: "2026-10-02T21:25:00Z", recovery_status: null },
          { id: "bulk-run", status: "completed_with_errors", mode: "bulk", organization_count: 87, resource_count: 10, started_at: "2026-10-02T12:00:00Z", recovery_status: "running" },
        ], counts: {}, failures: [], findings: [],
      } : undefined,
    }));
    renderApp("/migration");
    const picker = await screen.findByRole("combobox", { name: "Migration run" });
    expect(picker).toHaveTextContent("87 organizations");
    expect(screen.queryByLabelText("Run ID")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Load run" })).not.toBeInTheDocument();
    fireEvent.click(picker);
    fireEvent.click(await screen.findByRole("option", { name: /1 organization ·/ }));
    expect(refresh).toHaveBeenCalledWith({ run_id: "verification-run" });
  });

  it("opts out of the optional deployed app-logo request when no Docs logo is configured", async () => {
    renderApp("/");
    await screen.findByRole("heading", { level: 1, name: /^Welcome back/ });
    expect(document.querySelector("header[data-logo]")).toHaveAttribute("data-logo", "none");
    expect(document.querySelectorAll("header[data-logo]")).toHaveLength(1);
  });

  it("opens organization documentation from a named card without displaying its internal identifier", async () => {
    renderApp("/organizations");
    const card = await screen.findByRole("button", { name: "Northern Star" });
    expect(card).not.toHaveTextContent("org-1");
    expect(card).toHaveTextContent("Northern Star");
    fireEvent.click(card);
    await screen.findByRole("heading", { name: "Northern Star" });
  });

  it("keeps the catalog focused on records without platform-access boilerplate or duplicate descriptions", async () => {
    renderApp("/org/org-1/documents");
    expect(await screen.findByRole("heading", { level: 1, name: "All documents" })).toBeInTheDocument();
    expect((await screen.findAllByText("0 documents")).length).toBeGreaterThan(0);
    expect(screen.queryByText("Tenant access is enforced by Bifrost.")).not.toBeInTheDocument();
    expect(screen.queryByText("Source documentation imported from IT Glue.")).not.toBeInTheDocument();
    expect(screen.queryByText("Runbooks, guides, and organization documentation.")).not.toBeInTheDocument();
  });

  it("shows grouped bulk actions only after selecting records", async () => {
    mocks.viewer = { is_superuser: true, roles: [] };
    mocks.query.mockImplementation(async (table: string) => table === "docs-documents"
      ? { documents: [{ id: "native-document", data: { name: "Native runbook", source_system: "bifrost", archived: false } }], total: 1 }
      : { documents: [], total: 0 });
    renderApp("/org/org-1/documents");
    await screen.findByRole("checkbox", { name: "Select row native-document" });
    expect(screen.queryByRole("button", { name: "Archive selected" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Move selected" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox", { name: "Select row native-document" }));
    const actions = screen.getByRole("group", { name: "Selected record actions" });
    expect(within(actions).getByRole("button", { name: "Archive selected" })).toBeEnabled();
    expect(within(actions).getByRole("button", { name: "Move selected" })).toBeEnabled();
  });

  it("warns about imported-field replacement when editing rather than while reading", async () => {
    mocks.viewer = { is_superuser: true, roles: [] };
    mocks.get.mockResolvedValue({ id: "config-1", data: { flexible_asset_type_id: CONFIGURATION_ASSET_TYPE_ID, name: "Edge firewall", source_system: "itglue", organization_id: "org-1" } });
    renderApp("/org/org-1/configurations/config-1");
    await screen.findByRole("heading", { name: "Edge firewall" });
    expect(screen.queryByText(/Your edits remain available until/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(within(screen.getByRole("dialog", { name: "Edit asset" })).getByText(/Your edits remain available until/)).toBeInTheDocument();
  });

  it.each([
    ["configurations", "asset", "docs-assets"],
    ["locations", "location", "docs-locations"],
    ["flexible-assets", "asset", "docs-assets"],
  ])("changes %s enabled state from its detail with explicit record scope", async (kind, singular, table) => {
    mocks.viewer = { is_superuser: false, roles: ["Bifrost Docs Editor"] };
    mocks.get.mockResolvedValue({ id: "record-1", data: { flexible_asset_type_id: kind === "configurations" ? CONFIGURATION_ASSET_TYPE_ID : "type-1", name: "Native record", source_system: "bifrost", organization_id: "org-1", is_enabled: true, restricted: false } });
    renderApp(`/org/org-1/${kind}/record-1`);
    fireEvent.click(await screen.findByRole("button", { name: `Disable ${singular}` }));
    const confirmation = screen.getByRole("dialog", { name: `Disable ${singular}?` });
    expect(within(confirmation).queryByText(/IT Glue/)).not.toBeInTheDocument();
    expect(mocks.update).not.toHaveBeenCalled();
    fireEvent.click(within(confirmation).getByRole("button", { name: "Cancel" }));
    expect(mocks.update).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: `Disable ${singular}` }));
    mocks.get.mockResolvedValue({ id: "record-1", data: { flexible_asset_type_id: kind === "configurations" ? CONFIGURATION_ASSET_TYPE_ID : "type-1", name: "Native record", source_system: "bifrost", organization_id: "org-1", is_enabled: false, restricted: false } });
    fireEvent.click(within(screen.getByRole("dialog", { name: `Disable ${singular}?` })).getByRole("button", { name: "Disable record" }));
    if (kind === "locations") await waitFor(() => expect(mocks.update).toHaveBeenCalledWith(table, "record-1", { is_enabled: false }, "org-1"));
    else await waitFor(() => expect(mocks.mutate).toHaveBeenCalledWith("functions/revisions.py::docs_update_record", { kind: "flexible-assets", record_id: "record-1", values: { is_enabled: false } }));
    expect(await screen.findByRole("button", { name: `Enable ${singular}` })).toBeEnabled();
    expect(screen.getByText("Disabled")).toBeVisible();
  });

  it("warns about source overwrite only when confirming an imported enabled-state change", async () => {
    mocks.viewer = { is_superuser: true, roles: [] };
    mocks.get.mockResolvedValue({ id: "config-1", data: { flexible_asset_type_id: CONFIGURATION_ASSET_TYPE_ID, name: "Imported firewall", source_system: "itglue", organization_id: "org-1", is_enabled: false } });
    renderApp("/configurations/config-1");
    fireEvent.click(await screen.findByRole("button", { name: "Enable asset" }));
    const confirmation = screen.getByRole("dialog", { name: "Enable asset?" });
    expect(within(confirmation).getByText(/IT Glue may overwrite/)).toBeVisible();
    fireEvent.click(within(confirmation).getByRole("button", { name: "Enable record" }));
    await waitFor(() => expect(mocks.mutate).toHaveBeenCalledWith("functions/revisions.py::docs_update_record", { kind: "flexible-assets", record_id: "config-1", values: { is_enabled: true } }));
  });

  it.each([
    ["configurations", [], false],
    ["configurations", ["Bifrost Docs Editor"], true],
    ["passwords", ["Bifrost Docs Administrator"], false],
    ["documents", ["Bifrost Docs Administrator"], false],
  ])("hides enabled-state actions for unsupported or unauthorized %s details", async (kind, roles, restricted) => {
    mocks.viewer = { is_superuser: false, roles };
    mocks.get.mockResolvedValue({ id: "record-1", data: { flexible_asset_type_id: kind === "configurations" ? CONFIGURATION_ASSET_TYPE_ID : "type-1", name: "Read-only record", source_system: "bifrost", organization_id: "org-1", is_enabled: false, restricted } });
    renderApp(`/org/org-1/${kind}/record-1`);
    await screen.findByRole("heading", { name: "Read-only record" });
    expect(screen.queryByRole("button", { name: /^(Enable|Disable) / })).not.toBeInTheDocument();
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it.each([new Error("permission denied"), null])("preserves enabled state after failed or missing-record updates: %s", async (failure) => {
    mocks.viewer = { is_superuser: true, roles: [] };
    mocks.get.mockResolvedValue({ id: "config-1", data: { flexible_asset_type_id: CONFIGURATION_ASSET_TYPE_ID, name: "Native firewall", source_system: "bifrost", organization_id: "org-1", is_enabled: true } });
    if (failure) mocks.mutate.mockRejectedValue(failure); else mocks.mutate.mockResolvedValue(null);
    renderApp("/org/org-1/configurations/config-1");
    fireEvent.click(await screen.findByRole("button", { name: "Disable asset" }));
    fireEvent.click(within(screen.getByRole("dialog", { name: "Disable asset?" })).getByRole("button", { name: "Disable record" }));
    expect(await screen.findByText(failure ? "Your Bifrost role cannot change this record." : "This record is no longer available. Refresh the page before trying again.")).toBeVisible();
    expect(screen.getByRole("dialog", { name: "Disable asset?" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Disable asset" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Enable asset" })).not.toBeInTheDocument();
  });

  it("prevents duplicate enabled-state writes while saving and disables the action during editing", async () => {
    let complete: ((value: unknown) => void) | undefined;
    mocks.viewer = { is_superuser: true, roles: [] };
    mocks.get.mockResolvedValue({ id: "config-1", data: { flexible_asset_type_id: CONFIGURATION_ASSET_TYPE_ID, name: "Native firewall", source_system: "bifrost", organization_id: "org-1", is_enabled: true } });
    mocks.mutate.mockImplementation(() => new Promise(resolve => { complete = resolve; }));
    renderApp("/org/org-1/configurations/config-1");
    const action = await screen.findByRole("button", { name: "Disable asset" });
    fireEvent.click(action);
    const confirmation = screen.getByRole("dialog", { name: "Disable asset?" });
    fireEvent.click(within(confirmation).getByRole("button", { name: "Disable record" }));
    expect(action).toBeDisabled();
    const saving = within(confirmation).getByRole("button", { name: "Saving" });
    expect(saving).toBeDisabled();
    fireEvent.click(saving);
    expect(mocks.mutate).toHaveBeenCalledTimes(1);
    act(() => { complete!({ id: "config-1" }); });
    await waitFor(() => expect(action).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(action).toBeDisabled();
  });

  it("keeps the confirmed enabled-state action stable through a realtime record change", async () => {
    mocks.viewer = { is_superuser: true, roles: [] };
    mocks.get.mockResolvedValue({ id: "config-1", table_id: "configuration-table", data: { flexible_asset_type_id: CONFIGURATION_ASSET_TYPE_ID, name: "Native firewall", source_system: "bifrost", organization_id: "org-1", is_enabled: true } });
    renderApp("/org/org-1/configurations/config-1");
    fireEvent.click(await screen.findByRole("button", { name: "Disable asset" }));
    await waitFor(() => expect(mocks.subscribe).toHaveBeenCalledWith("configuration-table", expect.anything(), expect.any(Function), expect.any(Function)));
    mocks.get.mockResolvedValue({ id: "config-1", table_id: "configuration-table", data: { flexible_asset_type_id: CONFIGURATION_ASSET_TYPE_ID, name: "Native firewall", source_system: "bifrost", organization_id: "org-1", is_enabled: false } });
    const onEvent = mocks.subscribe.mock.calls.find(([table]) => table === "configuration-table")![2];
    act(() => onEvent({ type: "document_change" }));
    await screen.findByRole("button", { name: "Enable asset" });
    const confirmation = screen.getByRole("dialog", { name: "Disable asset?" });
    fireEvent.click(within(confirmation).getByRole("button", { name: "Disable record" }));
    await waitFor(() => expect(mocks.mutate).toHaveBeenCalledWith("functions/revisions.py::docs_update_record", { kind: "flexible-assets", record_id: "config-1", values: { is_enabled: false } }));
  });

  it("keeps the enabled-state trigger available for focus restoration during a background read", async () => {
    mocks.viewer = { is_superuser: true, roles: [] };
    mocks.get.mockResolvedValue({ id: "config-1", table_id: "configuration-table", data: { flexible_asset_type_id: CONFIGURATION_ASSET_TYPE_ID, name: "Native firewall", source_system: "bifrost", organization_id: "org-1", is_enabled: true } });
    renderApp("/org/org-1/configurations/config-1");
    const action = await screen.findByRole("button", { name: "Disable asset" });
    fireEvent.click(action);
    await waitFor(() => expect(mocks.subscribe).toHaveBeenCalledWith("configuration-table", expect.anything(), expect.any(Function), expect.any(Function)));
    mocks.get.mockImplementation(() => new Promise(() => {}));
    const onEvent = mocks.subscribe.mock.calls.find(([table]) => table === "configuration-table")![2];
    act(() => onEvent({ type: "document_change" }));
    await waitFor(() => expect(mocks.get).toHaveBeenCalledTimes(2));
    expect(screen.getByRole("dialog", { name: "Disable asset?" })).toBeInTheDocument();
    expect(action).toBeEnabled();
  });

  it("keeps imported record details focused on the record and its source link", async () => {
    mocks.viewer = { is_superuser: true, roles: [] };
    mocks.get.mockResolvedValue({ id: "config-1", data: { flexible_asset_type_id: CONFIGURATION_ASSET_TYPE_ID, name: "Edge firewall", source_system: "itglue", source_id: "source-42", source_url: "https://example.invalid/configuration", organization_id: "org-1" } });
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    try {
      renderApp("/org/org-1/configurations/config-1");
      await screen.findByRole("heading", { level: 1, name: "Edge firewall" });
      expect(screen.queryByText("IT Glue source")).not.toBeInTheDocument();
      expect(screen.queryByText("Source provenance")).not.toBeInTheDocument();
      expect(screen.queryByText(/Bifrost record config-1/)).not.toBeInTheDocument();
      expect(screen.queryByText("source-42")).not.toBeInTheDocument();
      expect(document.querySelector(".wiki-doc__source")).toHaveTextContent("IT Glue");
      const crumbs = screen.getByRole("navigation", { name: "Breadcrumb" });
      expect(within(crumbs).getByRole("link", { name: "Assets" })).toBeInTheDocument();
      expect(within(crumbs).getByText("Edge firewall")).toHaveAttribute("aria-current", "page");
      fireEvent.click(screen.getByRole("button", { name: "More asset actions" }));
      fireEvent.click(await screen.findByRole("menuitem", { name: "Open in IT Glue" }));
      expect(open).toHaveBeenCalledWith("https://example.invalid/configuration", "_blank", "noopener,noreferrer");
      expect(screen.getByText("No related items yet.")).toBeInTheDocument();
    } finally { open.mockRestore(); }
  });

  it("describes a native record deletion without an unrelated source-sync warning", async () => {
    mocks.viewer = { is_superuser: true, roles: [] };
    mocks.get.mockResolvedValue({ id: "config-1", data: { flexible_asset_type_id: CONFIGURATION_ASSET_TYPE_ID, name: "Native firewall", source_system: "bifrost", organization_id: "org-1" } });
    renderApp("/org/org-1/configurations/config-1");
    await screen.findByRole("heading", { level: 1, name: "Native firewall" });
    fireEvent.click(screen.getByRole("button", { name: "More asset actions" }));
    expect(screen.queryByRole("menuitem", { name: "Open in IT Glue" })).not.toBeInTheDocument();
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete asset" }));
    const dialog = screen.getByRole("dialog", { name: "Delete Asset?" });
    expect(within(dialog).getByText("This removes the record from Bifrost Docs.")).toBeInTheDocument();
    expect(within(dialog).queryByText(/IT Glue/)).not.toBeInTheDocument();
    expect(mocks.delete).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete record" }));
    await waitFor(() => expect(mocks.delete).toHaveBeenCalledWith("docs-assets", "config-1"));
  });

  it.each(["/org/org-1/documents/document-1", "/org/org-1/documents/new"])("preserves document navigation while working at %s", async (path) => {
    mocks.viewer = { is_superuser: true, roles: [] };
    renderApp(path);
    if (path.endsWith("new")) expect(await screen.findByRole("button", { name: "Create draft" })).toBeInTheDocument();
    else await screen.findByRole("heading", { level: 1, name: "Draft runbook" });
    expect(screen.getByRole("complementary", { name: "Document folders" })).toBeInTheDocument();
    expect(screen.getByRole("separator", { name: "Resize document navigation" })).toBeInTheDocument();
    await waitFor(() => expect(mocks.index).toHaveBeenCalledWith({ organization_id: "org-1" }));
  });

  it("offers a compact record-type picker that changes the queried catalog", async () => {
    renderApp("/browse");
    const picker = await screen.findByRole("combobox", { name: "Record type" });
    fireEvent.click(picker);
    fireEvent.click(screen.getByRole("option", { name: "Assets" }));
    await screen.findByLabelText("Search assets");
    expect(mocks.query).toHaveBeenCalledWith("docs-flexible-asset-types", expect.any(Object));
  });

  it("keeps browsing available to readers while hiding write controls", async () => {
    mocks.query.mockImplementation(async (table: string) => table === "docs-attachments"
      ? { documents: [{ id: "attachment-1", data: { file_name: "evidence.pdf", content_type: "application/pdf", size_bytes: 1024 } }], total: 1 }
      : table === "docs-relationships"
        ? { documents: [{ id: "relationship-1", data: { target_type: "documents", target_source_id: "related-1", relationship_type: "related" } }], total: 1 }
        : { documents: [], total: 0 });
    renderApp("/documents/document-1");

    await screen.findByRole("heading", { level: 1, name: "Draft runbook" });
    expect(await within(await findPanel("Related items")).findByText("Document unavailable")).toBeInTheDocument();
    expect(await within(panel("Attachments")).findByRole("button", { name: "Download evidence.pdf" })).toBeInTheDocument();
    expect(within(panel("Attachments")).getByText("Attachment uploads and deletion require Bifrost Docs Editor or Administrator access.")).toBeInTheDocument();

    expect(screen.queryByRole("button", { name: "Edit" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Publish" })).not.toBeInTheDocument();
    expect(screen.getByText("Publishing requires Bifrost Docs Editor access")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add related item" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Remove relationship/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Drop a file or browse" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Delete evidence.pdf" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "More document actions" }));
    expect((await screen.findAllByRole("menuitem")).map(item => item.textContent)).toEqual(["Copy link", "History", "Print"]);
  });

  it("keeps the reader and its supporting panels mounted during background record refresh", async () => {
    let finishRefresh: ((result: unknown) => void) | undefined;
    mocks.get.mockResolvedValueOnce({ ...draft, table_id: "documents-canonical-uuid" })
      .mockImplementation(() => new Promise(resolve => { finishRefresh = resolve; }));
    renderApp("/org/org-1/documents/document-1");
    await screen.findByRole("heading", { level: 1, name: "Draft runbook" });
    await waitFor(() => expect(mocks.subscribe).toHaveBeenCalledWith("documents-canonical-uuid", expect.anything(), expect.any(Function), expect.any(Function)));
    const attachments = await findPanel("Attachments");
    const reader = readerRegion();
    const onEvent = mocks.subscribe.mock.calls.find(([table]) => table === "documents-canonical-uuid")![2];
    act(() => onEvent({ type: "document_change" }));
    await waitFor(() => expect(mocks.get).toHaveBeenCalledTimes(2));

    expect(screen.getByRole("heading", { level: 1, name: "Draft runbook" })).toBeVisible();
    expect(panel("Attachments")).toBe(attachments);
    await act(async () => finishRefresh!({ ...draft, table_id: "documents-canonical-uuid", data: { ...draft.data, name: "Updated runbook" } }));
    expect(await screen.findByRole("heading", { level: 1, name: "Updated runbook" })).toBeVisible();
    expect(panel("Attachments")).toBe(attachments);
    expect(readerRegion()).toBe(reader);
  });

  it("clears the reader and supporting panels when record subscription access is revoked", async () => {
    let rejectRefresh: ((error: Error) => void) | undefined;
    mocks.get.mockResolvedValueOnce({ ...draft, table_id: "documents-canonical-uuid" })
      .mockImplementation(() => new Promise((_resolve, reject) => { rejectRefresh = reject; }));
    renderApp("/org/org-1/documents/document-1");
    await screen.findByRole("heading", { level: 1, name: "Draft runbook" });
    await waitFor(() => expect(mocks.subscribe).toHaveBeenCalledWith("documents-canonical-uuid", expect.anything(), expect.any(Function), expect.any(Function)));
    await findPanel("Attachments");
    const onEvent = mocks.subscribe.mock.calls.find(([table]) => table === "documents-canonical-uuid")![2];
    act(() => onEvent({ type: "subscription_revoked" }));
    await waitFor(() => expect(mocks.get).toHaveBeenCalledTimes(2));

    expect(screen.queryByRole("heading", { level: 1, name: "Draft runbook" })).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { level: 2, name: "Attachments" })).not.toBeInTheDocument();
    expect(screen.queryByText("Draft content")).not.toBeInTheDocument();
    await act(async () => rejectRefresh!(new Error("403 access denied")));
    expect(await screen.findByText("Record access denied")).toBeVisible();
  });

  it("clears the previous reader before the next record snapshot resolves", async () => {
    let finishNext: ((result: unknown) => void) | undefined;
    mocks.get.mockResolvedValueOnce(draft)
      .mockImplementation(() => new Promise(resolve => { finishNext = resolve; }));
    const view = render(<MemoryRouter initialEntries={["/org/org-1/documents/document-1"]}><RouteChange to={null} /><App /></MemoryRouter>);
    await screen.findByRole("heading", { level: 1, name: "Draft runbook" });
    await findPanel("Attachments");
    view.rerender(<MemoryRouter initialEntries={["/org/org-1/documents/document-1"]}><RouteChange to="/org/org-1/documents/document-2" /><App /></MemoryRouter>);
    await waitFor(() => expect(mocks.get).toHaveBeenCalledWith("docs-documents", "document-2", "org-1"));

    expect(screen.queryByRole("heading", { level: 1, name: "Draft runbook" })).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { level: 2, name: "Attachments" })).not.toBeInTheDocument();
    expect(screen.queryByText("Draft content")).not.toBeInTheDocument();
    await act(async () => finishNext!({ id: "document-2", data: { ...draft.data, name: "Second runbook" } }));
    expect(await screen.findByRole("heading", { level: 1, name: "Second runbook" })).toBeVisible();
  });

  it("refreshes the authoritative record after discarding a dirty in-place edit without writing the draft", async () => {
    mocks.viewer = { is_superuser: false, roles: ["Bifrost Docs Editor"] };
    mocks.get.mockResolvedValueOnce({ id: "document-1", data: { ...draft.data, name: "Original runbook" } })
      .mockResolvedValueOnce({ id: "document-1", data: { ...draft.data, name: "External server update" } });
    renderApp("/org/org-1/documents/document-1");

    expect(await screen.findByRole("heading", { level: 1, name: "Original runbook" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    const title = screen.getByRole("textbox", { name: "Title" });
    expect(title).toHaveValue("Original runbook");
    expect(screen.queryByRole("dialog", { name: "Edit document" })).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { level: 1, name: "Original runbook" })).not.toBeInTheDocument();
    fireEvent.change(title, { target: { value: "Unsaved local draft" } });
    expect(screen.getByRole("toolbar", { name: "Editing" })).toHaveTextContent("Unsaved changes");

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    const discard = screen.getByRole("dialog", { name: "Discard your changes?" });
    fireEvent.click(within(discard).getByRole("button", { name: "Keep editing" }));
    expect(screen.getByRole("textbox", { name: "Title" })).toHaveValue("Unsaved local draft");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(within(screen.getByRole("dialog", { name: "Discard your changes?" })).getByRole("button", { name: "Discard changes" }));

    expect(await screen.findByRole("heading", { level: 1, name: "External server update" })).toBeInTheDocument();
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.mutate).not.toHaveBeenCalled();
  });

  it("saves just the changed review details without overwriting the document lifecycle", async () => {
    mocks.viewer = { is_superuser: false, roles: ["Bifrost Docs Editor"] };
    mocks.get.mockResolvedValue({ ...draft, data: { ...draft.data, version_label: "3.2", owner: "Ops", last_reviewed_at: "2026-10-01" } });
    renderApp("/org/org-1/documents/document-1");
    expect(await screen.findByText("3.2")).toBeVisible();
    expect(within(screen.getByRole("complementary", { name: "Document details" })).getByText("Ops")).toBeVisible();
    expect(document.querySelector('time[datetime="2026-10-01"]')).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText("Owner"), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("Next review"), { target: { value: "2027-04-01" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(mocks.mutate).toHaveBeenCalledWith("functions/authoring.py::docs_update_draft", {
      document_id: "document-1", title: "Draft runbook", content: "Draft content", folder_id: null,
      metadata: { owner: "", next_review_at: "2027-04-01" },
    }));
  });

  it("saves an in-place document edit through the draft workflow and returns to the reader", async () => {
    mocks.viewer = { is_superuser: false, roles: ["Bifrost Docs Editor"] };
    mocks.get.mockResolvedValueOnce(draft).mockResolvedValue({ ...draft, data: { ...draft.data, name: "Renamed runbook" } });
    renderApp("/org/org-1/documents/document-1");

    await screen.findByRole("heading", { level: 1, name: "Draft runbook" });
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(screen.getByRole("combobox", { name: "Folder" })).toBeInTheDocument();
    expect(screen.getByText("Document content")).toBeInTheDocument();
    fireEvent.change(screen.getByRole("textbox", { name: "Title" }), { target: { value: "   " } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("A title is required.")).toBeInTheDocument();
    expect(mocks.mutate).not.toHaveBeenCalled();

    fireEvent.change(screen.getByRole("textbox", { name: "Title" }), { target: { value: "Renamed runbook" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(mocks.mutate).toHaveBeenCalledWith("functions/authoring.py::docs_update_draft", { document_id: "document-1", title: "Renamed runbook", content: "Draft content", folder_id: null }));
    expect(await screen.findByRole("heading", { level: 1, name: "Renamed runbook" })).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "Title" })).not.toBeInTheDocument();
  });

  it("warns about source replacement while editing an imported document in place", async () => {
    mocks.viewer = { is_superuser: false, roles: ["Bifrost Docs Editor"] };
    mocks.get.mockResolvedValue({ id: "document-1", data: { ...draft.data, name: "Imported runbook", source_system: "itglue", status: "published" } });
    renderApp("/org/org-1/documents/document-1");

    await screen.findByRole("heading", { level: 1, name: "Imported runbook" });
    expect(screen.queryByText("Synced from IT Glue")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(screen.getByText("Synced from IT Glue")).toBeInTheDocument();
    fireEvent.change(screen.getByRole("textbox", { name: "Title" }), { target: { value: "Imported runbook v2" } });
    fireEvent.keyDown(window, { key: "s", ctrlKey: true });
    await waitFor(() => expect(mocks.mutate).toHaveBeenCalledWith("functions/document_mutations.py::docs_update_document", expect.objectContaining({ document_id: "document-1", title: "Imported runbook v2" })));
  });

  it("keeps restricted documents read-only for editors without administrator access", async () => {
    mocks.viewer = { is_superuser: false, roles: ["Bifrost Docs Editor"] };
    mocks.get.mockResolvedValue({ ...draft, data: { ...draft.data, restricted: true } });
    renderApp("/org/org-1/documents/document-1");

    await screen.findByRole("heading", { level: 1, name: "Draft runbook" });
    expect(screen.getByText("Restricted")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Edit" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add related item" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "More document actions" }));
    expect(screen.queryByRole("menuitem", { name: "Delete document" })).not.toBeInTheDocument();
  });

  it("offers the same attachment upload control for supported non-document records", async () => {
    mocks.viewer = { is_superuser: false, roles: ["Bifrost Docs Editor"] };
    mocks.get.mockResolvedValue({ id: "config-1", data: { flexible_asset_type_id: CONFIGURATION_ASSET_TYPE_ID, name: "NETBIRD", source_system: "itglue", organization_id: "org-1", restricted: false } });
    mocks.query.mockImplementation(async (table: string) => table === "docs-attachments"
      ? { documents: [{ id: "attachment-9", data: { file_name: "gonorthern-star.pem", content_type: "application/x-pem", size_bytes: 19419 } }], total: 1 }
      : { documents: [], total: 0 });
    renderApp("/configurations/config-1");

    await screen.findByRole("heading", { name: "NETBIRD" });
    expect(await screen.findByText("gonorthern-star.pem")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Download / })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Upload attachment" })).toBeInTheDocument();
  });

  it("renders attachments and related items once, in the reading appendix when narrow and the rail when wide", async () => {
    const resize = readerResize();
    renderApp("/org/org-1/documents/document-1");
    await screen.findByRole("heading", { level: 1, name: "Draft runbook" });
    const article = screen.getByRole("article", { name: "Document content" });

    // jsdom reports no width, so the reader falls back to the 1024px window: narrow.
    const support = () => screen.getByRole("complementary", { name: "Document details" });
    expect(screen.getAllByRole("heading", { level: 2, name: "Attachments" })).toHaveLength(1);
    expect(support().closest(".wiki-doc.is-wide")).toBeNull();
    expect(within(support()).getByRole("heading", { level: 2, name: "Attachments" })).toBeInTheDocument();
    expect(within(support()).getByRole("heading", { level: 2, name: "Related items" })).toBeInTheDocument();
    expect(within(article).queryByRole("heading", { level: 2, name: "Attachments" })).not.toBeInTheDocument();
    const panel = support();

    resize(1200);
    expect(support()).toBe(panel); // same element: resizing never remounts supporting panels
    expect(support().closest(".wiki-doc.is-wide")).not.toBeNull();
    expect(screen.getAllByRole("heading", { level: 2, name: "Attachments" })).toHaveLength(1);

    resize(700);
    expect(support()).toBe(panel);
    expect(support().closest(".wiki-doc.is-wide")).toBeNull();
  });

  it("keeps embedded image registry entries out of the file attachment list", async () => {
    mocks.query.mockImplementation(async (table: string) => table === "docs-attachments" ? { documents: [
      { id: "file-1", data: { file_name: "guide.pdf", file_kind: "attachment", size_bytes: 1024 } },
      { id: "image-1", data: { file_name: "23cf0b1842ce5499", file_kind: "document_image", size_bytes: 2048 } },
    ], total: 2 } : { documents: [], total: 0 });
    renderApp("/org/org-1/documents/document-1");
    expect(await screen.findByRole("button", { name: "Download guide.pdf" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Download 23cf0b1842ce5499" })).not.toBeInTheDocument();
    expect(mocks.delete).not.toHaveBeenCalled();
    expect(mocks.mutate).not.toHaveBeenCalled();
  });

  it("uses the attachment filename as its download action rather than a file heading", async () => {
    mocks.viewer = { is_superuser: false, roles: ["Bifrost Docs Editor"] };
    mocks.query.mockImplementation(async (table: string) => table === "docs-attachments" ? { documents: [{ id: "attachment-1", data: { file_name: "evidence.pdf", content_type: "application/pdf", size_bytes: 1024 } }], total: 1 } : { documents: [], total: 0 });
    renderApp("/org/org-1/documents/document-1");
    const download = await screen.findByRole("button", { name: "Download evidence.pdf" });
    expect(download.textContent).toBe("evidence.pdf");
    expect(download.closest("li")!.querySelector("strong")).toBeNull();
  });

  it("uses compact document and attachment actions and stages a dropped file without uploading it", async () => {
    mocks.viewer = { is_superuser: false, roles: ["Bifrost Docs Editor"] };
    mocks.query.mockImplementation(async (table: string) => table === "docs-attachments"
      ? { documents: [{ id: "attachment-1", data: { file_name: "evidence.pdf", content_type: "application/pdf", size_bytes: 1024 } }], total: 1 }
      : { documents: [], total: 0 });
    renderApp("/org/org-1/documents/document-1");
    await screen.findByRole("heading", { level: 1, name: "Draft runbook" });
    const topbar = readerRegion().querySelector(".wiki-doc__topbar") as HTMLElement;
    expect(within(topbar).getByRole("navigation", { name: "Breadcrumb" })).toBeInTheDocument();
    expect(within(topbar).getByRole("button", { name: "Edit" })).toHaveTextContent("Edit");
    expect(within(topbar).getByRole("button", { name: "More document actions" })).toBeInTheDocument();
    const attachment = (await screen.findByText("evidence.pdf")).closest("li")!;
    expect(within(attachment).getByRole("button", { name: /^Download / }).textContent).toBe("evidence.pdf");
    const drop = screen.getByRole("button", { name: "Drop a file or browse" });
    fireEvent.drop(drop, { dataTransfer: { files: [new File(["hello"], "guide.pdf", { type: "application/pdf" })] } });
    expect(screen.getByRole("button", { name: "Upload attachment" })).not.toBeDisabled();
    expect(screen.getByText("guide.pdf")).toBeInTheDocument();
    expect(mocks.mutate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Upload attachment" }));
    await waitFor(() => expect(mocks.mutate).toHaveBeenCalledWith("functions/attachments.py::docs_register_attachment", expect.objectContaining({ file_name: "guide.pdf", parent_document_id: "document-1", parent_type: "documents" })));
  });

  it("offers copy link, source, print, and confirmed delete from the document actions menu", async () => {
    mocks.viewer = { is_superuser: false, roles: ["Bifrost Docs Editor"] };
    mocks.get.mockResolvedValue({ ...draft, data: { ...draft.data, source_url: "https://example.invalid/doc" } });
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    const print = vi.spyOn(window, "print").mockImplementation(() => {});
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    try {
      renderApp("/org/org-1/documents/document-1");
      await screen.findByRole("heading", { level: 1, name: "Draft runbook" });
      const menu = screen.getByRole("button", { name: "More document actions" });
      fireEvent.click(menu);
      expect((await screen.findAllByRole("menuitem")).map(item => item.textContent)).toEqual(["Copy link", "History", "Open in IT Glue", "Print", "Delete document"]);
      fireEvent.click(screen.getByRole("menuitem", { name: "Copy link" }));
      await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
      expect(await screen.findByText("Link copied", { selector: "[role=status]" })).toBeInTheDocument();
      fireEvent.click(menu);
      fireEvent.click(await screen.findByRole("menuitem", { name: "Open in IT Glue" }));
      expect(open).toHaveBeenCalledWith("https://example.invalid/doc", "_blank", "noopener,noreferrer");
      fireEvent.click(menu);
      fireEvent.click(await screen.findByRole("menuitem", { name: "Print" }));
      expect(print).toHaveBeenCalledTimes(1);
      fireEvent.click(menu);
      fireEvent.click(await screen.findByRole("menuitem", { name: "Delete document" }));
      const confirmation = screen.getByRole("dialog", { name: "Delete Document?" });
      expect(mocks.mutate).not.toHaveBeenCalled();
      fireEvent.click(within(confirmation).getByRole("button", { name: "Delete record" }));
      await waitFor(() => expect(mocks.mutate).toHaveBeenCalledWith("functions/document_mutations.py::docs_delete_document", { document_id: "document-1" }));
    } finally { print.mockRestore(); open.mockRestore(); }
  });

  it("links the reader breadcrumbs through the document's folder trail", async () => {
    mocks.get.mockResolvedValue({ ...draft, data: { ...draft.data, folder_id: "folder-network" } });
    mocks.index.mockResolvedValue({ organization_id: "org-1", folders: [
      { id: "folder-runbooks", name: "Runbooks", parent_id: "" },
      { id: "folder-network", name: "Network", parent_id: "folder-runbooks" },
    ], documents: [{ id: "document-1", name: "Draft runbook", folder_id: "folder-network", status: "draft", source_system: "bifrost" }] });
    renderApp("/org/org-1/documents/document-1");
    await screen.findByRole("heading", { level: 1, name: "Draft runbook" });
    const crumbs = screen.getByRole("navigation", { name: "Breadcrumb" });
    await waitFor(() => expect(within(crumbs).getAllByRole("link").map(link => link.textContent)).toEqual(["Documents", "Runbooks", "Network"]));
    expect(within(crumbs).getByRole("link", { name: "Documents" })).toHaveAttribute("href", "/org/org-1/documents");
    expect(within(crumbs).getByRole("link", { name: "Network" })).toHaveAttribute("href", "/org/org-1/documents?folder=folder-network");
    const meta = readerRegion().querySelector(".wiki-doc__meta") as HTMLElement;
    expect(meta).toHaveTextContent("Bifrost");
    expect(within(meta).getByText("Draft")).toBeInTheDocument();
  });

  it("registers a configuration attachment with its normalized parent type and canonical path", async () => {
    mocks.viewer = { is_superuser: false, roles: ["Bifrost Docs Editor"] };
    mocks.get.mockResolvedValue({ id: "config-1", data: { flexible_asset_type_id: CONFIGURATION_ASSET_TYPE_ID, name: "NETBIRD", source_system: "itglue", organization_id: "org-1", restricted: false } });
    mocks.query.mockResolvedValue({ documents: [], total: 0 });
    const randomUUID = vi.spyOn(crypto, "randomUUID").mockReturnValue("cc1e9bc7-5f15-4c98-bb65-c1dc6a610b6f");
    renderApp("/configurations/config-1");

    await screen.findByRole("heading", { name: "NETBIRD" });
    fireEvent.change(screen.getByLabelText("Choose attachment"), {
      target: { files: [new File(["configuration notes"], "network guide.pdf", { type: "application/pdf" })] },
    });
    fireEvent.click(screen.getByRole("button", { name: "Upload attachment" }));

    await waitFor(() => expect(mocks.mutate).toHaveBeenCalledWith(
      "functions/attachments.py::docs_register_attachment",
      expect.objectContaining({
        parent_document_id: "config-1",
        parent_type: "flexible_assets",
        storage_path: "org-1/bifrost/configurations/config-1/cc1e9bc7-5f15-4c98-bb65-c1dc6a610b6f/network_guide.pdf",
      }),
    ));
    randomUUID.mockRestore();
  });

  it("provides a collapsible section jump on narrow layouts once a document has more than two headings", async () => {
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    mocks.get.mockResolvedValue({ id: "document-1", data: { name: "Runbook", content: "<h2>Install agent</h2><p>Steps</p><h2>Verify</h2><p>Check</p><h3>Logs</h3><p>Read</p>", source_system: "bifrost", status: "draft", organization_id: "org-1", restricted: false } });
    renderApp("/org/org-1/documents/document-1");

    const summary = await screen.findByText("On this page");
    const details = summary.closest("details")!;
    expect(details).not.toHaveAttribute("open");
    expect(within(details).getByText("3")).toBeInTheDocument();
    details.open = true;
    const sections = within(details).getByRole("navigation", { name: "Document sections" });
    const install = within(sections).getByRole("link", { name: "Install agent" });
    expect(install).toHaveAttribute("href", "#section-install-agent");
    expect(within(sections).getByRole("link", { name: "Logs" }).closest("li")).toHaveAttribute("data-depth", "1");
    expect(document.getElementById("section-install-agent")).toHaveTextContent("Install agent");
    fireEvent.click(install);
    expect(scrollIntoView).toHaveBeenCalledWith(expect.objectContaining({ block: "start" }));
    expect(install).toHaveAttribute("aria-current", "location");
    expect(details.open).toBe(false);
  });

  it("keeps short documents free of an outline and shows the outline rail on wide layouts", async () => {
    const resize = readerResize();
    mocks.get.mockResolvedValue({ id: "document-1", data: { name: "Runbook", content: "<h2>Install agent</h2><p>Steps</p><h2>Verify</h2><p>Check</p>", source_system: "bifrost", status: "draft", organization_id: "org-1", restricted: false } });
    renderApp("/org/org-1/documents/document-1");

    await screen.findByRole("heading", { level: 2, name: "Install agent" });
    expect(screen.queryByText("On this page")).not.toBeInTheDocument();
    resize(1200);
    const outline = screen.getByRole("navigation", { name: "Document sections" });
    const rail = outline.closest(".wiki-doc__outline-slot") as HTMLElement;
    expect(rail).not.toBeNull();
    expect(within(outline).getAllByRole("link").map(link => link.getAttribute("href"))).toEqual(["#section-install-agent", "#section-verify"]);
    expect(within(outline).getByRole("link", { name: "Install agent" })).toHaveAttribute("aria-current", "location");
    expect(within(rail).getByText("On this page")).toBeInTheDocument();
  });

  it("drops a leading block that repeats the document title from the reader body", async () => {
    mocks.get.mockResolvedValue({ id: "document-1", data: { name: "Firewall runbook", content: "<p><font size=6>Firewall runbook</font></p><p>Open the console.</p>", source_system: "itglue", organization_id: "org-1", restricted: false } });
    renderApp("/org/org-1/documents/document-1");

    const article = await screen.findByRole("article", { name: "Document content" });
    expect(await within(article).findByText("Open the console.")).toBeInTheDocument();
    expect(within(article).getAllByText("Firewall runbook")).toHaveLength(1);
    expect(article.querySelector("font")).toBeNull();
    expect(readerRegion().querySelector(".wiki-doc__meta")).toHaveTextContent("IT Glue");
  });

  it("keeps imported document table semantics inside keyboard-accessible scrolling regions", async () => {
    mocks.get.mockResolvedValue({ id: "document-1", data: { name: "Process", organization_id: "org-1", source_system: "itglue", content: '<table><caption>Service tasks</caption><colgroup><col span="2"></colgroup><thead><tr><th scope="col">Board</th><th scope="col">Description</th></tr></thead><tbody><tr><td rowspan="2">Implementation</td><td><a href="https://example.com/runbook">Runbook</a></td></tr><tr><td>Configure the solution</td></tr></tbody></table><p>After the first table.</p><table><tr><td colspan="2">Second table</td></tr></table>' } });
    renderApp("/org/org-1/documents/document-1");
    const first = await screen.findByRole("region", { name: "Service tasks" });
    expect(first).toHaveAttribute("tabindex", "0");
    expect(within(first).getByRole("table", { name: "Service tasks" })).toBeInTheDocument();
    expect(within(first).getByRole("cell", { name: "Implementation" })).toHaveAttribute("rowspan", "2");
    expect(within(first).getByRole("link", { name: "Runbook" })).toHaveAttribute("href", "https://example.com/runbook");
    expect(first.querySelector("colgroup col")).toHaveAttribute("span", "2");
    const second = screen.getByRole("region", { name: "Table 2" });
    expect(within(second).getByRole("cell", { name: "Second table" })).toHaveAttribute("colspan", "2");
    expect(screen.getByText("After the first table.").closest('[role="region"]')).toBeNull();
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.mutate).not.toHaveBeenCalled();
  });

  it("contains nested imported tables within their outer notes scroller", async () => {
    mocks.get.mockResolvedValue({ id: "config-1", data: { flexible_asset_type_id: CONFIGURATION_ASSET_TYPE_ID, name: "NETBIRD", organization_id: "org-1", traits: { notes: '<table><tr><td>Outer cell<table><tr><td>Nested cell</td></tr></table></td></tr></table><script>window.tableExecuted=true</script>' } } });
    renderApp("/configurations/config-1");
    const region = await screen.findByRole("region", { name: "Table 1" });
    expect(within(region).getAllByRole("table")).toHaveLength(2);
    expect(region.querySelector('[role="region"]')).toBeNull();
    expect(region.parentElement?.querySelector("script")).toBeNull();
  });

  it("renders imported notes as sanitized rich text", async () => {
    mocks.get.mockResolvedValue({ id: "config-1", data: { flexible_asset_type_id: CONFIGURATION_ASSET_TYPE_ID, name: "NETBIRD", organization_id: "org-1", traits: { notes: '<p><strong>Restart gateway</strong></p><script>window.notesExecuted=true</script><img src="x" onerror="alert(1)">' } } });
    renderApp("/configurations/config-1");
    expect(await screen.findByText("Restart gateway")).toHaveProperty("tagName", "STRONG");
    const notes = screen.getByText("Restart gateway").closest("section")!;
    expect(notes.querySelector("script")).toBeNull();
    expect(notes.querySelector("[onerror]")).toBeNull();
  });

  it("quarantines unverifiable attachments instead of offering a download", async () => {
    mocks.query.mockImplementation(async (table: string) => table === "docs-attachments"
      ? { documents: [{ id: "attachment-bad", data: { file_name: "gonorthern-star.pem", content_type: "application/x-pem", size_bytes: 19419, quarantined: true, integrity_error: "Stored content is HTML, not a PEM file." } }], total: 1 }
      : { documents: [], total: 0 });
    renderApp("/documents/document-1");

    expect(await screen.findByText(/Quarantined: Stored content is HTML/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Download / })).not.toBeInTheDocument();
  });

  it("shows quarantined managed lazy images as unavailable without requesting source URLs", async () => {
    mocks.get.mockImplementation(async (table: string) => table === "docs-attachments"
      ? { id: "image-1", data: { organization_id: "org-1", quarantined: true } }
      : { ...draft, data: { ...draft.data, content: '<p><img alt="Network map" data-src="bifrost-attachment:image-1"></p>' } });
    renderApp("/documents/document-1");
    const image = await screen.findByAltText("Network map — image unavailable");
    expect(image).not.toHaveAttribute("src");
    expect(image).not.toHaveAttribute("data-src");
    expect(mocks.get).toHaveBeenCalledWith("docs-attachments", "image-1");
    expect(mocks.download).not.toHaveBeenCalled();
  });

  it("hides catalog creation from readers", async () => {
    renderApp("/browse?type=documents");

    await screen.findByRole("heading", { name: "Records" });
    expect(screen.queryByRole("button", { name: "New Document" })).not.toBeInTheDocument();
  });

  it("uses an organization-scoped folder picker for a new document draft", async () => {
    mocks.viewer = { is_superuser: false, roles: ["Bifrost Docs Editor"] };
    mocks.query.mockImplementation(async (table: string) => table === "docs-document-folders"
      ? { documents: [{ id: "folder-1", data: { name: "Runbooks", organization_id: "org-1" } }], total: 1 }
      : { documents: [], total: 0 });
    renderApp("/org/org-1/documents/new");

    const picker = await screen.findByRole("combobox", { name: "Folder" });
    expect(screen.queryByLabelText("Folder ID")).not.toBeInTheDocument();
    await waitFor(() => expect(picker).toBeEnabled());
    fireEvent.click(picker);
    fireEvent.click(await screen.findByRole("option", { name: "Runbooks" }));
    expect(picker).toHaveTextContent("Runbooks");
    expect(mocks.query).toHaveBeenCalledWith("docs-document-folders", expect.objectContaining({ where: expect.objectContaining({ organization_id: "org-1" }) }));
  });

  // Regression (fixed): NewDocument's cancel builds `${catalogPath(...)}?folder=…`, but catalogPath already
  // ends in `?type=documents`, so the URL gets a second "?" and the folder is dropped on return.
  it("starts a new draft in the folder named by ?folder= and returns there on a clean cancel", async () => {
    mocks.viewer = { is_superuser: false, roles: ["Bifrost Docs Editor"] };
    mocks.query.mockImplementation(async (table: string) => table === "docs-document-folders"
      ? { documents: [{ id: "folder-1", data: { name: "Runbooks", organization_id: "org-1" } }], total: 1 }
      : { documents: [], total: 0 });
    mocks.index.mockResolvedValue({ organization_id: "org-1", folders: [{ id: "folder-1", name: "Runbooks", parent_id: "" }], documents: [] });
    renderApp("/org/org-1/documents/new?folder=folder-1");

    const picker = await screen.findByRole("combobox", { name: "Folder" });
    await waitFor(() => expect(picker).toHaveTextContent("Runbooks"));
    expect(screen.getByRole("toolbar", { name: "Editing" })).toHaveTextContent("New draft");
    expect(screen.getByText(/Drafts stay inside Northern Star until a Bifrost Docs Administrator publishes them\./)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Create draft" }));
    expect(await screen.findByText("A title and content are required.")).toBeInTheDocument();
    expect(mocks.mutate).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog", { name: "Discard your changes?" })).not.toBeInTheDocument();
    expect(await screen.findByRole("heading", { level: 1, name: "Runbooks" })).toBeInTheDocument();
  });

  it("asks before discarding a titled new draft", async () => {
    mocks.viewer = { is_superuser: false, roles: ["Bifrost Docs Editor"] };
    renderApp("/org/org-1/documents/new");

    fireEvent.change(await screen.findByRole("textbox", { name: "Title" }), { target: { value: "Firewall runbook" } });
    expect(screen.getByRole("toolbar", { name: "Editing" })).toHaveTextContent("New draft · Unsaved changes");
    fireEvent.keyDown(window, { key: "Escape" });
    const discard = screen.getByRole("dialog", { name: "Discard your changes?" });
    fireEvent.click(within(discard).getByRole("button", { name: "Discard changes" }));
    expect(await screen.findByRole("heading", { level: 1, name: "All documents" })).toBeInTheDocument();
    expect(mocks.mutate).not.toHaveBeenCalled();
  });

  it("keeps the canonical folder subscription through the first acknowledgement refresh", async () => {
    mocks.viewer = { is_superuser: false, roles: ["Bifrost Docs Editor"] };
    const events: Array<(event: { type: string }) => void> = [];
    mocks.subscribe.mockImplementation((_tableId: string, _filter: unknown, onEvent: (event: { type: string }) => void) => {
      events.push(onEvent);
      return mocks.unsubscribe;
    });
    mocks.query.mockImplementation(async (table: string) => table === "docs-document-folders"
      ? { table_id: "folders-canonical-uuid", documents: [{ id: "folder-1", data: { name: "Runbooks", organization_id: "org-1" } }], total: 1 }
      : { documents: [], total: 0 });

    renderApp("/org/org-1/documents/new");
    await screen.findByRole("combobox", { name: "Folder" });
    await waitFor(() => expect(events).toHaveLength(2));
    const folderReads = () => mocks.query.mock.calls.filter(([table]) => table === "docs-document-folders").length;
    const before = folderReads();
    // The acknowledgement reuses the fresh rows; a real change refreshes them.
    events[0]({ type: "subscribed" });
    await new Promise(resolve => setTimeout(resolve, 300));
    expect(folderReads()).toBe(before);
    events[0]({ type: "document_change" });

    await waitFor(() => expect(folderReads()).toBeGreaterThan(before));
    expect(mocks.subscribe).toHaveBeenCalledTimes(2);
    expect(mocks.unsubscribe).not.toHaveBeenCalled();
  });

  // Regression (fixed): useDocumentIndex keeps its table ids in unscoped state and clears them in an
  // effect, so the first render after an organization change subscribes the new scope with the old table id.
  it("clears a prior organization table ID before the replacement scope snapshot resolves", async () => {
    mocks.viewer = { is_superuser: false, roles: ["Bifrost Docs Editor"] };
    const resolveSecondScope: Array<(result: unknown) => void> = [];
    mocks.query.mockImplementation((table: string, options?: { where?: { organization_id?: string } }) => {
      if (table !== "docs-document-folders") return Promise.resolve({ documents: [], total: 0 });
      if (options?.where?.organization_id === "org-b") return new Promise((resolve) => { resolveSecondScope.push(resolve); });
      return Promise.resolve({ table_id: "folders-canonical-uuid", documents: [{ id: "folder-a", data: { name: "A runbooks", organization_id: "org-a" } }], total: 1 });
    });
    const view = render(<MemoryRouter initialEntries={["/org/org-a/documents/new"]}><RouteChange to={null} /><App /></MemoryRouter>);
    await screen.findByRole("combobox", { name: "Folder" });
    await waitFor(() => expect(mocks.subscribe).toHaveBeenCalledWith("folders-canonical-uuid", { eq: [{ row: "organization_id" }, "org-a"] }, expect.any(Function), expect.any(Function)));

    view.rerender(<MemoryRouter initialEntries={["/org/org-a/documents/new"]}><RouteChange to="/org/org-b/documents/new" /><App /></MemoryRouter>);
    // Every org-a subscription (folder picker options and the sidebar's title index) is torn down, and
    // nothing subscribes for org-b with the old table id before org-b's own snapshot resolves.
    const scoped = (organizationId: string) => mocks.subscribe.mock.calls.filter(([, filter]) => JSON.stringify(filter) === JSON.stringify({ eq: [{ row: "organization_id" }, organizationId] }));
    const orgASubscriptions = scoped("org-a").length;
    expect(orgASubscriptions).toBeGreaterThanOrEqual(2);
    await waitFor(() => expect(mocks.unsubscribe).toHaveBeenCalledTimes(orgASubscriptions));
    expect(scoped("org-b")).toHaveLength(0);

    resolveSecondScope.forEach(resolve => resolve({ table_id: "folders-canonical-uuid", documents: [{ id: "folder-b", data: { name: "B runbooks", organization_id: "org-b" } }], total: 1 }));
    await waitFor(() => expect(mocks.subscribe).toHaveBeenCalledWith("folders-canonical-uuid", { eq: [{ row: "organization_id" }, "org-b"] }, expect.any(Function), expect.any(Function)));
  });

  it("renders the staff dashboard launcher before any recent visits", async () => {
    renderApp("/");
    await screen.findByRole("heading", { level: 1, name: /^Welcome back/ });
    const main = screen.getByRole("main");
    expect(within(main).getByRole("button", { name: /Search all documentation/ })).toBeInTheDocument();
    expect(within(main).queryByRole("heading", { name: "Jump back in" })).not.toBeInTheDocument();
    expect(await within(main).findByRole("button", { name: "Northern Star" })).toBeInTheDocument();
    expect(within(main).queryByText("Total documents")).not.toBeInTheDocument();
  });

  it("filters documents by folder from the folder tree", async () => {
    mocks.index.mockResolvedValue({ organization_id: "org-1", folders: [{ id: "folder-1", name: "Runbooks", parent_id: "" }, { id: "folder-2", name: "Network", parent_id: "folder-1" }], documents: [{ id: "doc-1", name: "Network runbook", folder_id: "folder-1", source_system: "itglue" }] });
    mocks.query.mockImplementation(async (table: string) => table === "docs-documents"
      ? { documents: [{ id: "doc-1", data: { name: "Network runbook", folder_id: "folder-1", source_system: "itglue" } }], total: 1 }
      : { documents: [], total: 0 });
    renderApp("/org/org-1/documents");

    const tree = await screen.findByRole("complementary", { name: "Document folders" });
    expect(await screen.findByText("1 document across 2 folders")).toBeInTheDocument();
    const subfolders = screen.getByRole("list", { name: "Folders" });
    expect(within(subfolders).getByRole("listitem")).toHaveAttribute("href", "/org/org-1/documents?folder=folder-1");
    expect(within(tree).getByRole("button", { name: /^All documents/ })).toHaveAttribute("aria-current", "true");
    fireEvent.click(within(tree).getByRole("button", { name: /^Runbooks/ }));
    await waitFor(() => {
      expect(mocks.query).toHaveBeenCalledWith(
        "docs-documents",
        expect.objectContaining({ where: expect.objectContaining({ folder_id: "folder-1", archived: { ne: true } }) }),
      );
    });
    expect(await screen.findByRole("heading", { level: 1, name: "Runbooks" })).toBeInTheDocument();
    expect(within(screen.getByRole("list", { name: "Subfolders" })).getByRole("listitem")).toHaveTextContent("Network");
    expect(screen.getByRole("navigation", { name: "Breadcrumb" })).toHaveTextContent("Documents");
  });

  it("scopes old configuration bookmarks to the seeded asset type and displays its fields", async () => {
    mocks.query.mockImplementation(async (table: string) => {
      if (table === "docs-assets") return { documents: [{ id: "config-1", data: { flexible_asset_type_id: CONFIGURATION_ASSET_TYPE_ID, name: "Edge firewall", traits: { configuration_type_name: "Firewall", configuration_status_name: "Active" }, organization_id: "org-1" } }], total: 1 };
      if (table === "docs-flexible-asset-types") return { documents: [configurationType], total: 1 };
      return { documents: [], total: 0 };
    });
    renderApp("/org/org-1/configurations");

    expect(await screen.findByRole("heading", { name: "Configurations" })).toBeInTheDocument();
    expect(await screen.findByText("Firewall")).toBeVisible();
    expect(screen.getByText("Active")).toBeVisible();
    await waitFor(() => expect(mocks.query).toHaveBeenCalledWith(
      "docs-assets",
      expect.objectContaining({ where: expect.objectContaining({ organization_id: "org-1", flexible_asset_type_id: CONFIGURATION_ASSET_TYPE_ID }) }),
    ));
  });

  it("sorts catalog pages through the table query before changing pages", async () => {
    mocks.query.mockImplementation(async (table: string) => table === "docs-assets"
      ? { documents: [{ id: "config-1", data: { flexible_asset_type_id: CONFIGURATION_ASSET_TYPE_ID, name: "Edge firewall", organization_id: "org-1" } }], total: 1 }
      : { documents: [], total: 0 });
    renderApp("/org/org-1/configurations");

    await screen.findByText("Edge firewall");
    mocks.query.mockClear();
    fireEvent.click(screen.getByRole("button", { name: /Name/ }));
    await waitFor(() => expect(mocks.query).toHaveBeenCalledWith(
      "docs-assets",
      expect.objectContaining({ order_by: "name", order_dir: "asc" }),
    ));
  });

  it("persists the legacy configuration metadata fields on creation", async () => {
    mocks.viewer = { is_superuser: false, roles: ["Bifrost Docs Editor"] };
    mocks.query.mockImplementation(async (table: string) => table === "docs-flexible-asset-types"
      ? { documents: [configurationType], total: 1 } : { documents: [], total: 0 });
    renderApp("/org/org-1/configurations");

    fireEvent.click(await screen.findByRole("button", { name: "New asset" }));
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Edge firewall" } });
    fireEvent.change(await screen.findByLabelText("Asset tag"), { target: { value: "IT-99" } });
    fireEvent.change(screen.getByLabelText("IP address"), { target: { value: "10.0.0.1" } });
    fireEvent.change(screen.getByLabelText("MAC address"), { target: { value: "00:11:22:33:44:55" } });
    fireEvent.change(screen.getByLabelText("Notes"), { target: { value: "Perimeter device" } });
    fireEvent.click(screen.getByRole("button", { name: "Create asset" }));

    await waitFor(() => expect(mocks.mutate).toHaveBeenCalledWith(
      "functions/record_writes.py::docs_create_record",
      { organization_id: "org-1", kind: "flexible-assets", request_id: expect.any(String), values: expect.objectContaining({
        flexible_asset_type_id: CONFIGURATION_ASSET_TYPE_ID, traits: expect.objectContaining({ asset_tag: "IT-99",
        ip_address: "10.0.0.1",
        mac_address: "00:11:22:33:44:55",
        notes: "Perimeter device" }),
      }) },
    ));
  });

  it("opens a shared asset type across every organization from the global grid", async () => {
    mocks.query.mockImplementation(async (table: string) => {
      if (table === "docs-flexible-asset-types") {
        return { documents: [
          { id: "type-1", data: { name: "Active Directory", fields: [], source_system: "itglue", source_id: "shared-1", organization_id: null } },
        ], total: 1 };
      }
      return { documents: [], total: 0 };
    });
    renderApp("/browse?type=flexible-assets");

    await screen.findByRole("button", { name: /Active Directory/ });
    expect(screen.getAllByRole("button", { name: /Active Directory/ })).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: /Active Directory/ }));
    // The global list is the regular list page without an organization filter.
    await screen.findByRole("table", { name: "Assets" });
    await waitFor(() => {
      expect(mocks.query).toHaveBeenCalledWith(
        "docs-assets",
        expect.objectContaining({ where: expect.objectContaining({ flexible_asset_type_id: "type-1" }) }),
      );
    });
    const assetQuery = mocks.query.mock.calls.find(([table]) => table === "docs-assets");
    expect(assetQuery?.[1].where).not.toHaveProperty("organization_id");
  });

  it("shows matching records when searching from the flexible asset type grid", async () => {
    mocks.query.mockImplementation(async (table: string) => {
      if (table === "docs-flexible-asset-types") return { documents: [{ id: "type-1", data: { name: "Endpoints", fields: [] } }], total: 1 };
      if (table === "docs-assets") return { documents: [{ id: "router-1", data: { name: "Matching Router", organization_id: "org-1", flexible_asset_type_id: "type-1" } }], total: 1 };
      return { documents: [], total: 0 };
    });
    renderApp("/browse?type=flexible-assets");
    await screen.findByRole("button", { name: /Endpoints/ });
    fireEvent.change(screen.getByLabelText("Search assets"), { target: { value: "Router" } });
    const results = await screen.findByRole("table", { name: "Assets" });
    expect(within(results).getByText("Matching Router")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    await screen.findByRole("button", { name: /Endpoints/ });
    expect(screen.queryByRole("table", { name: "Assets" })).not.toBeInTheDocument();
  });

  it("confirms a selected document archive, including imported documents, before invoking the bulk workflow", async () => {
    mocks.viewer = { is_superuser: false, roles: ["Bifrost Docs Editor"] };
    mocks.query.mockImplementation(async (table: string) => table === "docs-documents"
      ? { documents: [
        { id: "native-document", data: { name: "Native runbook", source_system: "bifrost", archived: false } },
        { id: "source-document", data: { name: "Imported runbook", source_system: "itglue", archived: false } },
      ], total: 2 }
      : { documents: [], total: 0 });
    renderApp("/browse?type=documents");

    await screen.findByText("Native runbook");
    fireEvent.click(screen.getByRole("checkbox", { name: "Select row native-document" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Select row source-document" }));
    expect(screen.queryByRole("button", { name: "Restore selected" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Archive selected" }));

    const confirmation = await screen.findByRole("dialog", { name: "Archive selected documents?" });
    expect(confirmation).toHaveTextContent("if one changes in IT Glue, the next sync applies IT Glue's archive state");
    expect(mocks.mutate).not.toHaveBeenCalled();
    fireEvent.click(within(confirmation).getByRole("button", { name: "Archive 2 documents" }));
    expect(mocks.mutate).toHaveBeenCalledWith(
      "functions/document_mutations.py::docs_bulk_archive_documents",
      { document_ids: ["native-document", "source-document"], archived: true },
    );
  });

  it("moves selected native drafts through the scoped folder picker", async () => {
    mocks.viewer = { is_superuser: false, roles: ["Bifrost Docs Editor"] };
    mocks.query.mockImplementation(async (table: string) => {
      if (table === "docs-documents") return { documents: [{ id: "native-document", data: { name: "Native runbook", content: "Draft content", source_system: "bifrost", status: "draft", organization_id: "org-1", archived: false } }], total: 1 };
      if (table === "docs-document-folders") return { documents: [{ id: "folder-2", data: { name: "Network", organization_id: "org-1" } }], total: 1 };
      return { documents: [], total: 0 };
    });
    renderApp("/org/org-1/documents");

    await screen.findByText("Native runbook");
    fireEvent.click(screen.getByRole("checkbox", { name: "Select row native-document" }));
    fireEvent.click(screen.getByRole("button", { name: "Move selected" }));
    const confirmation = await screen.findByRole("dialog", { name: "Move selected documents?" });
    fireEvent.click(within(confirmation).getByRole("combobox", { name: "Destination folder" }));
    fireEvent.click(await screen.findByRole("option", { name: "Network" }));
    fireEvent.click(within(confirmation).getByRole("button", { name: "Move 1 document" }));
    await waitFor(() => expect(mocks.mutate).toHaveBeenCalledWith(
      "functions/authoring.py::docs_update_draft",
      { document_id: "native-document", folder_id: "folder-2" },
    ));
  });

  it.each([true, false])("routes password archive state %s through the Editor workflow", async (archived) => {
    const action = archived ? "Archive" : "Restore";
    mocks.viewer = { is_superuser: false, roles: ["Bifrost Docs Editor"] };
    mocks.query.mockImplementation(async (table: string) => table === "docs-passwords"
      ? { documents: [
        { id: "password-metadata", data: { name: "VPN account", username: "operator", archived: !archived } },
      ], total: 1 }
      : { documents: [], total: 0 });
    renderApp("/browse?type=passwords");

    await screen.findByText("VPN account");
    if (!archived) fireEvent.click(screen.getByRole("switch", { name: "Show archived" }));
    fireEvent.click(await screen.findByRole("checkbox", { name: "Select row password-metadata" }));
    fireEvent.click(screen.getByRole("button", { name: `${action} selected` }));
    const confirmation = await screen.findByRole("dialog", { name: `${action} selected passwords?` });
    fireEvent.click(within(confirmation).getByRole("button", { name: `${action} 1 password` }));

    expect(mocks.mutate).toHaveBeenCalledWith(
      "functions/revisions.py::docs_set_password_archived",
      { password_id: "password-metadata", archived },
    );
    expect(mocks.update).not.toHaveBeenCalled();
    const passwordQuery = mocks.query.mock.calls.find(([table]) => table === "docs-passwords");
    expect(passwordQuery?.[1].where).toMatchObject({ archived: { ne: true } });
  });

  it.each([
    ["configurations", "docs-assets"],
    ["locations", "docs-locations"],
    ["assets/asset-type-1", "docs-assets"],
  ])("hides disabled %s records by default without hiding legacy native records", async (route, table) => {
    const rows = [
      { id: "active-record", data: { name: "Active record", is_enabled: true } },
      { id: "legacy-record", data: { name: "Legacy record" } },
      { id: "disabled-record", data: { name: "Disabled record", is_enabled: false } },
    ];
    mocks.query.mockImplementation(async (name: string, options: { where?: { is_enabled?: { ne?: boolean } } }) => {
      if (name !== table) return { documents: [], total: 0 };
      const selected = options.where?.is_enabled?.ne === false ? rows.filter(row => row.data.is_enabled !== false) : rows;
      return { documents: selected, total: selected.length };
    });
    renderApp(`/org/org-1/${route}`);
    await screen.findByText("Legacy record");
    expect(screen.queryByText("Disabled record")).not.toBeInTheDocument();
    expect(mocks.query).toHaveBeenCalledWith(table, expect.objectContaining({ where: expect.objectContaining({ organization_id: "org-1", is_enabled: { ne: false } }) }));
    const toggle = screen.getByRole("switch", { name: "Show disabled" });
    expect(toggle).toHaveAttribute("aria-checked", "false");
    fireEvent.click(toggle);
    expect(await screen.findByText("Disabled record")).toBeVisible();
    expect(toggle).toHaveAttribute("aria-checked", "true");
    fireEvent.click(toggle);
    await waitFor(() => expect(screen.queryByText("Disabled record")).not.toBeInTheDocument());
    expect(screen.getByText("Legacy record")).toBeVisible();
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("restores a bookmarked disabled view and resets pagination while preserving search and asset type", async () => {
    mocks.query.mockImplementation(async (table: string) => table === "docs-assets"
      ? { documents: [{ id: "record-1", data: { name: "Edge firewall", organization_id: "org-1" } }], total: 60 }
      : { documents: [], total: 0 });
    renderApp("/org/org-1/configurations?q=Edge&page=3&configurationType=Firewall&configurationStatus=Active&showDisabled=1");
    const toggle = await screen.findByRole("switch", { name: "Show disabled" });
    expect(toggle).toHaveAttribute("aria-checked", "true");
    await waitFor(() => expect(mocks.query).toHaveBeenCalledWith("docs-assets", expect.objectContaining({ offset: 50, where: { flexible_asset_type_id: CONFIGURATION_ASSET_TYPE_ID, organization_id: "org-1", name: { contains: "Edge" } } })));
    fireEvent.click(toggle);
    await waitFor(() => expect(mocks.query).toHaveBeenCalledWith("docs-assets", expect.objectContaining({ offset: 0, where: { flexible_asset_type_id: CONFIGURATION_ASSET_TYPE_ID, organization_id: "org-1", name: { contains: "Edge" }, is_enabled: { ne: false } } })));
    expect(screen.getByRole("textbox", { name: "Search assets" })).toHaveValue("Edge");
  });

  it("clears selected record actions when the disabled filter changes", async () => {
    mocks.viewer = { is_superuser: false, roles: ["Bifrost Docs Editor"] };
    mocks.query.mockImplementation(async (table: string) => table === "docs-assets"
      ? { documents: [{ id: "config-1", data: { flexible_asset_type_id: CONFIGURATION_ASSET_TYPE_ID, name: "Edge firewall", organization_id: "org-1", is_enabled: true } }], total: 1 }
      : { documents: [], total: 0 });
    renderApp("/org/org-1/configurations");
    await screen.findByText("Edge firewall");
    fireEvent.click(screen.getByRole("checkbox", { name: "Select row config-1" }));
    expect(screen.getByRole("button", { name: "Disable selected" })).toBeVisible();
    fireEvent.click(screen.getByRole("switch", { name: "Show disabled" }));
    expect(screen.queryByRole("button", { name: "Disable selected" })).not.toBeInTheDocument();
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("uses the shared type library even from an organization route", async () => {
    mocks.viewer = { is_superuser: true, roles: [] };
    renderApp("/org/org-1/flexible-asset-types");
    await screen.findByRole("heading", { name: "Flexible asset types" });
    const listing = mocks.query.mock.calls.find(([table, options]) => table === "docs-flexible-asset-types" && options.limit === 25);
    expect(listing).toBeDefined();
    expect(listing?.[1].where?.organization_id).toBeUndefined();
    expect(screen.queryByRole("button", { name: /new flexible asset type/i })).toBeNull();
  });

  it.each(["passwords", "flexible-asset-types"])("does not reinterpret %s lifecycle through the disabled filter", async kind => {
    renderApp(`/org/org-1/${kind}?showDisabled=1`);
    await screen.findByRole("heading", { name: kind === "passwords" ? "Passwords" : "Flexible asset types" });
    expect(screen.queryByRole("switch", { name: "Show disabled" })).not.toBeInTheDocument();
    const listingCalls = mocks.query.mock.calls.filter(([table, options]) => table === `docs-${kind}` && options.limit === 25);
    expect(listingCalls.length).toBeGreaterThan(0);
    for (const [, options] of listingCalls) expect(options.where?.is_enabled).toBeUndefined();
  });

  it("hides archived documents by default and reveals them with Show archived instead of the enabled filter", async () => {
    const rows = [
      { id: "current", data: { name: "Current runbook", organization_id: "org-1", archived: false } },
      { id: "archived", data: { name: "Archived runbook", organization_id: "org-1", archived: true } },
    ];
    mocks.query.mockImplementation(async (table: string, options: { where?: { archived?: { ne?: boolean } } }) => {
      if (table !== "docs-documents") return { documents: [], total: 0 };
      const selected = options.where?.archived?.ne === true ? rows.filter(row => !row.data.archived) : rows;
      return { documents: selected, total: selected.length };
    });
    renderApp("/org/org-1/documents");

    expect(await screen.findByText("Current runbook")).toBeInTheDocument();
    expect(screen.queryByText("Archived runbook")).not.toBeInTheDocument();
    expect(screen.queryByRole("switch", { name: "Show disabled" })).not.toBeInTheDocument();
    const toggle = screen.getByRole("switch", { name: "Show archived" });
    expect(toggle).toHaveAttribute("aria-checked", "false");
    const listingCalls = () => mocks.query.mock.calls.filter(([table, options]) => table === "docs-documents" && options.limit === 25);
    for (const [, options] of listingCalls()) {
      expect(options.where).toEqual(expect.objectContaining({ organization_id: "org-1", archived: { ne: true } }));
      expect(options.where?.is_enabled).toBeUndefined();
    }
    fireEvent.click(toggle);
    expect(await screen.findByText("Archived runbook")).toBeInTheDocument();
    expect(within(screen.getByText("Archived runbook").closest("tr")!).getByText("Archived")).toBeInTheDocument();
    expect(listingCalls().at(-1)![1].where).toEqual({ organization_id: "org-1" });
  });

  it("confirms a bounded configuration disable before table updates", async () => {
    mocks.viewer = { is_superuser: false, roles: ["Bifrost Docs Editor"] };
    mocks.query.mockImplementation(async (table: string) => table === "docs-assets"
      ? { documents: [{ id: "config-1", data: { flexible_asset_type_id: CONFIGURATION_ASSET_TYPE_ID, name: "Edge firewall", organization_id: "org-1", is_enabled: true, source_system: "itglue" } }], total: 1 }
      : { documents: [], total: 0 });
    renderApp("/org/org-1/configurations");

    await screen.findByText("Edge firewall");
    expect(screen.getByRole("columnheader", { name: "Name" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox", { name: "Select row config-1" }));
    fireEvent.click(screen.getByRole("button", { name: "Disable selected" }));
    const confirmation = await screen.findByRole("dialog", { name: "Disable selected assets?" });
    expect(mocks.update).not.toHaveBeenCalled();
    expect(within(confirmation).getByText(/IT Glue may overwrite/)).toBeInTheDocument();
    fireEvent.click(within(confirmation).getByRole("button", { name: "Disable 1 asset" }));
    await waitFor(() => expect(mocks.mutate).toHaveBeenCalledWith("functions/revisions.py::docs_update_record", { kind: "flexible-assets", record_id: "config-1", values: { is_enabled: false } }));
  });

  it("requires an explicit confirmation before publishing a native draft", async () => {
    mocks.viewer = { is_superuser: false, roles: ["Bifrost Docs Administrator"] };
    renderApp("/documents/document-1");

    fireEvent.click(await screen.findByRole("button", { name: "Publish" }));
    expect(screen.queryByText("Publishing requires Bifrost Docs Editor access")).not.toBeInTheDocument();

    const confirmation = await screen.findByRole("dialog", { name: "Publish draft?" });
    expect(mocks.mutate).not.toHaveBeenCalled();
    fireEvent.click(within(confirmation).getByRole("button", { name: "Publish draft" }));
    expect(mocks.mutate).toHaveBeenCalledWith("functions/authoring.py::docs_publish_draft", { document_id: "document-1", confirmed: true });
  });

  // Regression (fixed): DocumentReaderLayout renders `supporting` in the appendix or the rail, so a width
  // change across 940px remounts Attachments/RelatedItems and drops their local state (the old DocumentTools
  // lifted that state above the layout).
  it("retains a selected attachment when the reader moves supporting panels between appendix and rail", async () => {
    mocks.viewer = { is_superuser: false, roles: ["Bifrost Docs Editor"] };
    const resize = readerResize();
    renderApp("/org/org-1/documents/document-1");
    await findPanel("Attachments");
    resize(1200);
    const file = new File(["runbook"], "selected-runbook.txt", { type: "text/plain" });
    fireEvent.change(screen.getByLabelText("Choose attachment"), { target: { files: [file] } });
    expect(screen.getByRole("button", { name: "Drop a file or browse" })).toHaveTextContent(file.name);
    resize(800);
    expect(within(screen.getByRole("complementary", { name: "Document details" })).getByRole("button", { name: "Drop a file or browse" })).toHaveTextContent(file.name);
    resize(1200);
    expect(screen.getByRole("button", { name: "Drop a file or browse" })).toHaveTextContent(file.name);
    expect(screen.getByRole("button", { name: "Upload attachment" })).toBeEnabled();
    expect(mocks.upload).not.toHaveBeenCalled();
  });

  it("keeps an upload busy across layout transitions and completes it once", async () => {
    mocks.viewer = { is_superuser: false, roles: ["Bifrost Docs Editor"] };
    let finishGrant!: () => void;
    mocks.mutate.mockImplementation((reference: string) => reference.endsWith("::docs_ensure_file_grant")
      ? new Promise<void>(resolve => { finishGrant = resolve; }) : Promise.resolve({}));
    const resize = readerResize();
    renderApp("/org/org-1/documents/document-1");
    await findPanel("Attachments");
    resize(1200);
    const file = new File(["runbook"], "selected-runbook.txt", { type: "text/plain" });
    fireEvent.change(screen.getByLabelText("Choose attachment"), { target: { files: [file] } });
    fireEvent.click(screen.getByRole("button", { name: "Upload attachment" }));
    expect(screen.getByRole("button", { name: "Uploading attachment" })).toBeDisabled();
    resize(800);
    expect(screen.getByRole("button", { name: "Uploading attachment" })).toBeDisabled();
    await act(async () => finishGrant());
    await waitFor(() => expect(mocks.upload).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByRole("button", { name: "Upload attachment" })).toBeDisabled());
    resize(1200);
    expect(screen.getByRole("button", { name: "Drop a file or browse" })).not.toHaveTextContent(file.name);
    expect(mocks.upload).toHaveBeenCalledTimes(1);
  });

  // Regression (fixed): same remount; an open "Add related item" picker and its query are discarded.
  it("preserves the relationship picker and query when the reader moves between appendix and rail", async () => {
    mocks.viewer = { is_superuser: false, roles: ["Bifrost Docs Editor"] };
    const resize = readerResize();
    renderApp("/org/org-1/documents/document-1");
    await findPanel("Related items");
    resize(1200);
    fireEvent.click(screen.getByRole("button", { name: "Add related item" }));
    const picker = await screen.findByRole("dialog", { name: "Add related item" });
    fireEvent.change(within(picker).getByLabelText("Search query"), { target: { value: "Recovery" } });
    resize(800);
    expect(screen.getByRole("dialog", { name: "Add related item" })).toBe(picker);
    expect(within(picker).getByLabelText("Search query")).toHaveValue("Recovery");
    resize(1200);
    expect(screen.getByRole("dialog", { name: "Add related item" })).toBe(picker);
    fireEvent.keyDown(picker, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Add related item" })).not.toBeInTheDocument());
    expect(panel("Related items")).toBeVisible();
    expect(mocks.insert).not.toHaveBeenCalled();
  });

  it("clears supporting drafts when navigating to a different document", async () => {
    mocks.viewer = { is_superuser: false, roles: ["Bifrost Docs Editor"] };
    mocks.get.mockImplementation(async (_table: string, id: string) => id === "document-2"
      ? { ...draft, id, data: { ...draft.data, name: "Other runbook" } } : draft);
    const view = render(<MemoryRouter initialEntries={["/org/org-1/documents/document-1"]}><RouteChange to={null} /><App /></MemoryRouter>);
    await findPanel("Attachments");
    fireEvent.change(screen.getByLabelText("Choose attachment"), { target: { files: [new File(["draft"], "private-draft.txt")] } });
    fireEvent.click(screen.getByRole("button", { name: "Add related item" }));
    fireEvent.change(within(await screen.findByRole("dialog", { name: "Add related item" })).getByLabelText("Search query"), { target: { value: "Recovery" } });
    view.rerender(<MemoryRouter initialEntries={["/org/org-1/documents/document-1"]}><RouteChange to="/org/org-1/documents/document-2" /><App /></MemoryRouter>);
    await screen.findByRole("heading", { level: 1, name: "Other runbook" });
    expect(screen.queryByRole("dialog", { name: "Add related item" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Drop a file or browse" })).not.toHaveTextContent("private-draft.txt");
    expect(screen.getByRole("button", { name: "Upload attachment" })).toBeDisabled();
    expect(mocks.upload).not.toHaveBeenCalled();
  });

  it("confirms attachment deletion before invoking its cleanup workflow", async () => {
    mocks.viewer = { is_superuser: false, roles: ["Bifrost Docs Editor"] };
    mocks.query.mockImplementation(async (table: string) => table === "docs-attachments"
      ? { documents: [{ id: "attachment-1", data: { file_name: "evidence.pdf", content_type: "application/pdf", size_bytes: 1024 } }], total: 1 }
      : { documents: [], total: 0 });
    renderApp("/documents/document-1");

    const attachment = (await screen.findByText("evidence.pdf")).closest("li");
    expect(attachment).not.toBeNull();
    fireEvent.click(within(attachment!).getByRole("button", { name: "Delete evidence.pdf" }));

    const confirmation = await screen.findByRole("dialog", { name: "Delete attachment?" });
    expect(mocks.mutate).not.toHaveBeenCalled();
    fireEvent.click(within(confirmation).getByRole("button", { name: "Delete attachment" }));
    expect(mocks.mutate).toHaveBeenCalledWith("functions/attachments.py::docs_delete_attachment", { attachment_id: "attachment-1" });
  });

  it.each([
    ["documents", "docs-documents", "/org/org-1/documents/document-1"],
    ["flexible_assets", "docs-assets", "/org/org-1/configurations/document-1"],
    ["locations", "docs-locations", "/org/org-1/locations/document-1"],
    ["flexible_assets", "docs-assets", "/org/org-1/assets/type-1/document-1"],
  ])("loads attachments beyond the first page for %s with unchanged parent and organization filters", async (parentType, parentTable, route) => {
    const attachments = Array.from({ length: 205 }, (_, index) => ({ id: `file-${index}`, data: { organization_id: "org-1", parent_id: draft.id, parent_type: parentType, file_name: `Evidence ${index}.txt`, size_bytes: 20 } }));
    mocks.get.mockImplementation(async (table: string) => table === parentTable ? { ...draft, data: { ...draft.data, flexible_asset_type_id: CONFIGURATION_ASSET_TYPE_ID } } : { id: "type-1", data: { name: "Runbook type" } });
    mocks.query.mockImplementation(async (table: string, options) => table === "docs-attachments"
      ? { documents: attachments.slice(options.offset ?? 0, (options.offset ?? 0) + options.limit), total: attachments.length, table_id: "canonical-attachments" }
      : { documents: [], total: 0 });
    renderApp(route);
    expect(await screen.findByRole("button", { name: "Download Evidence 204.txt" })).toBeVisible();
    const pages = mocks.query.mock.calls.filter(([table]) => table === "docs-attachments");
    expect(pages.map(([, options]) => options.offset)).toEqual([0, 100, 200]);
    for (const [, options] of pages) expect(options.where).toEqual({ parent_id: draft.id, parent_type: parentType, organization_id: "org-1" });
    expect(mocks.subscribe).toHaveBeenCalledWith("canonical-attachments", { eq: [{ row: "organization_id" }, "org-1"] }, expect.any(Function), expect.any(Function));
  });

  it("finds real attachments after an entire page of document images", async () => {
    const attachments = Array.from({ length: 105 }, (_, index) => ({ id: `image-${index}`, data: { file_kind: "document_image", file_name: `inline-${index}.png` } }));
    attachments.push({ id: "real-file", data: { file_kind: "attachment", file_name: "Recovery notes.txt" } });
    mocks.query.mockImplementation(async (table: string, options) => table === "docs-attachments"
      ? { documents: attachments.slice(options.offset ?? 0, (options.offset ?? 0) + options.limit), total: attachments.length }
      : { documents: [], total: 0 });
    renderApp("/org/org-1/documents/document-1");
    expect(await screen.findByRole("button", { name: "Download Recovery notes.txt" })).toBeVisible();
    expect(screen.queryByRole("button", { name: /Download inline-/ })).not.toBeInTheDocument();
    expect(screen.queryByText("No files attached.")).not.toBeInTheDocument();
  });

  it("loads named relationship targets beyond the first page with the parent scope retained", async () => {
    const relationships = Array.from({ length: 205 }, (_, index) => ({ id: `related-${index}`, data: { organization_id: "org-1", source_destination_id: draft.id, target_type: "documents", target_destination_id: index === 204 ? "last-target" : "" } }));
    mocks.get.mockImplementation(async (_table: string, id: string) => id === "last-target"
      ? { id, data: { name: "Last linked runbook", organization_id: "org-1" } } : draft);
    mocks.query.mockImplementation(async (table: string, options) => table === "docs-relationships"
      ? { documents: relationships.slice(options.offset ?? 0, (options.offset ?? 0) + options.limit), total: relationships.length }
      : { documents: [], total: 0 });
    renderApp("/org/org-1/documents/document-1");
    expect(await screen.findByRole("link", { name: "Last linked runbook" })).toHaveAttribute("href", "/documents/last-target");
    const pages = mocks.query.mock.calls.filter(([table]) => table === "docs-relationships");
    expect(pages.map(([, options]) => options.offset)).toEqual([0, 100, 200]);
    for (const [, options] of pages) expect(options.where).toEqual({ source_destination_id: draft.id, organization_id: "org-1" });
  });

  it.each([
    ["docs-attachments", "Attachments", "Attachments unavailable"],
    ["docs-relationships", "Related items", "Related items are restricted"],
  ] as const)("surfaces a denied later %s page instead of treating the first page as complete", async (tableName, title, errorTitle) => {
    mocks.query.mockImplementation(async (table: string, options) => {
      if (table !== tableName) return { documents: [], total: 0 };
      if (options.offset >= 100) throw new Error("403 access denied");
      return { documents: Array.from({ length: 100 }, (_, index) => ({ id: `partial-${index}`, data: { file_name: "Partial proof.txt", target_type: "documents", target_destination_id: "" } })), total: 150 };
    });
    renderApp("/org/org-1/documents/document-1");
    const section = await findPanel(title);
    expect(await within(section).findByText(errorTitle, { exact: true })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Download Partial proof.txt" })).not.toBeInTheDocument();
    expect(screen.queryByText("Document unavailable")).not.toBeInTheDocument();
  });

  it("discards a pending supporting page after document navigation without querying another stale page", async () => {
    const oldPage = Array.from({ length: 100 }, (_, index) => ({ id: `old-file-${index}`, data: { file_name: "Old document proof.txt" } }));
    let completePage!: (result: { documents: typeof oldPage; total: number }) => void;
    mocks.get.mockImplementation(async (_table: string, id: string) => id === "document-2"
      ? { ...draft, id, data: { ...draft.data, name: "Other runbook" } } : draft);
    mocks.query.mockImplementation(async (table: string, options) => {
      if (table !== "docs-attachments" || options.where.parent_id !== draft.id) return { documents: [], total: 0 };
      if (options.offset === 100) return new Promise(resolve => { completePage = resolve; });
      return { documents: oldPage, total: 300 };
    });
    const view = render(<MemoryRouter initialEntries={["/org/org-1/documents/document-1"]}><RouteChange to={null} /><App /></MemoryRouter>);
    await findPanel("Attachments");
    await waitFor(() => expect(completePage).toBeTypeOf("function"));
    view.rerender(<MemoryRouter initialEntries={["/org/org-1/documents/document-1"]}><RouteChange to="/org/org-1/documents/document-2" /><App /></MemoryRouter>);
    await screen.findByRole("heading", { level: 1, name: "Other runbook" });
    await act(async () => completePage({ documents: oldPage, total: 300 }));
    expect(await screen.findByText("No files attached.")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Download Old document proof.txt" })).not.toBeInTheDocument();
    const oldQueries = mocks.query.mock.calls.filter(([table, options]) => table === "docs-attachments" && options.where.parent_id === draft.id);
    expect(oldQueries.map(([, options]) => options.offset)).toEqual([0, 100]);
  });

  it.each([
    ["docs-attachments", ".attachments"],
    ["docs-relationships", ".related-items"],
  ])("keeps the %s list and scroll position mounted during a background refresh", async (tableName, selector) => {
    const documents = Array.from({ length: 20 }, (_, index) => ({ id: `proof-${index}`, data: { file_name: `Proof ${index}.txt`, target_type: "documents", target_destination_id: "" } }));
    let refreshing = false;
    let completeRefresh!: (result: { documents: typeof documents; total: number; table_id: string }) => void;
    const tableId = `canonical-${tableName}`;
    mocks.query.mockImplementation(async (table: string) => {
      if (table !== tableName) return { documents: [], total: 0 };
      if (refreshing) return new Promise(resolve => { completeRefresh = resolve; });
      return { documents, total: documents.length, table_id: tableId };
    });
    mocks.get.mockResolvedValue({ ...draft, data: { ...draft.data, asset_kind: "flexible-assets" } });
    const view = renderApp("/org/org-1/configurations/document-1");
    await waitFor(() => expect(view.container.querySelector(`${selector} li`)).toBeInTheDocument());
    const list = view.container.querySelector(`${selector} ul`)!;
    list.scrollTop = 128;
    const subscription = mocks.subscribe.mock.calls.find(([id]) => id === tableId);
    expect(subscription).toBeDefined();
    refreshing = true;
    act(() => subscription![2]({ type: "document_change" }));
    await waitFor(() => expect(completeRefresh).toBeTypeOf("function"));
    expect(view.container.querySelector(`${selector} ul`)).toBe(list);
    expect(list.scrollTop).toBe(128);
    expect(list).toHaveAttribute("aria-busy", "true");
    await act(async () => completeRefresh({ documents, total: documents.length, table_id: tableId }));
    expect(view.container.querySelector(`${selector} ul`)).toBe(list);
    expect(list.scrollTop).toBe(128);
    expect(list).toHaveAttribute("aria-busy", "false");
    act(() => subscription![2]({ type: "subscription_revoked" }));
    expect(view.container.querySelector(`${selector} ul`)).not.toBeInTheDocument();
  });

  it("creates assets by choosing a named type from the selected organization", async () => {
    mocks.viewer = { is_superuser: false, roles: ["Bifrost Docs Editor"] };
    mocks.query.mockImplementation(async (table: string) => table === "docs-flexible-asset-types"
      ? { documents: [{ id: "type-1", data: { name: "Network devices", organization_id: "org-1" } }], total: 1 }
      : { documents: [], total: 0 });
    mocks.get.mockResolvedValue({ id: "type-1", data: { organization_id: "org-1", fields: [{ key: "hostname", name: "Hostname", type: "text" }] } });
    renderApp("/org/org-1/assets");
    fireEvent.click(await screen.findByRole("button", { name: "New asset" }));
    const dialog = await screen.findByRole("dialog", { name: "New asset" });
    const picker = within(dialog).getByRole("combobox", { name: "Asset type" });
    expect(within(dialog).queryByLabelText("Flexible asset type ID")).not.toBeInTheDocument();
    await waitFor(() => expect(picker).toBeEnabled());
    fireEvent.click(picker);
    fireEvent.click(await screen.findByRole("option", { name: "Network devices" }));
    fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "Edge router" } });
    fireEvent.change(await within(dialog).findByLabelText("Hostname"), { target: { value: "edge-01" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Create asset" }));
    await waitFor(() => expect(mocks.mutate).toHaveBeenCalledWith("functions/record_writes.py::docs_create_record", { organization_id: "org-1", request_id: expect.any(String), kind: "flexible-assets", values: expect.objectContaining({ flexible_asset_type_id: "type-1", traits: { hostname: "edge-01" } }) }));
    // Asset types are one shared library: the picker reads it without an organization filter.
    expect(mocks.query).toHaveBeenCalledWith("docs-flexible-asset-types", expect.objectContaining({ where: {} }));
  });

  it("uses one record type selector and clears the previous search when switching kinds", async () => {
    renderApp("/browse?type=documents&q=runbook");
    const selector = await screen.findByRole("combobox", { name: "Record type" });
    expect(screen.queryByRole("tablist", { name: "Record type" })).not.toBeInTheDocument();
    fireEvent.click(selector);
    fireEvent.click(screen.getByRole("option", { name: "Locations" }));
    expect(await screen.findByRole("textbox", { name: "Search locations" })).toHaveValue("");
    await waitFor(() => expect(mocks.query).toHaveBeenCalledWith("docs-locations", expect.objectContaining({ where: expect.not.objectContaining({ name: { contains: "runbook" } }) })));
  });

  it("shows visible folder names in the all-organization document catalog", async () => {
    mocks.query.mockImplementation(async (table: string) => table === "docs-document-folders"
      ? { documents: [{ id: "folder-1", data: { name: "Runbooks", organization_id: "org-1" } }], total: 1 }
      : table === "docs-documents" ? { documents: [{ ...draft, data: { ...draft.data, folder_id: "folder-1" } }], total: 1 }
      : { documents: [], total: 0 });
    renderApp("/browse?type=documents");
    const table = await screen.findByRole("table", { name: "Documents" });
    expect((await within(table).findAllByText("Runbooks"))[0]).toBeVisible();
    expect(within(table).queryByText("Folder unavailable")).not.toBeInTheDocument();
  });

  it("presents document content as a named reader without a redundant Content heading", async () => {
    renderApp("/org/org-1/documents/document-1");
    const content = await screen.findByRole("article", { name: "Document content" });
    expect(within(content).getByText("Draft content")).toBeVisible();
    expect(within(content).getByRole("heading", { level: 1, name: "Draft runbook" })).toHaveClass("wiki-doc__title");
    expect(screen.queryByRole("heading", { name: "Content" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Back to browse" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Attachments" })).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 2, name: "Attachments" })).toBeInTheDocument();
  });


  it("marks the open document in its folder tree and lets its folder collapse", async () => {
    mocks.index.mockResolvedValue({ organization_id: "org-1", folders: [{ id: "folder-1", name: "Runbooks", parent_id: "" }], documents: [{ id: "document-1", name: "Draft runbook", folder_id: "folder-1", status: "draft", source_system: "bifrost" }] });
    renderApp("/org/org-1/documents/document-1");
    const tree = await screen.findByRole("complementary", { name: "Document folders" });
    const current = await within(tree).findByRole("button", { name: "Draft runbook" });
    expect(current).toHaveAttribute("aria-current", "page");
    expect(within(tree).getByRole("button", { name: /^All documents/ })).not.toHaveAttribute("aria-current");
    fireEvent.click(within(tree).getByRole("button", { name: "Collapse Runbooks" }));
    expect(within(tree).queryByRole("button", { name: "Draft runbook" })).not.toBeInTheDocument();
    expect(mocks.query.mock.calls.filter(([table]) => table === "docs-documents" || table === "docs-document-folders").every(([, options]) => options.limit === 1 || options.limit === 100 || options.skip_count === true)).toBe(true);
  });

  it("uses the saved source override for dashboard branding without widening its source query", async () => {
    const tile = {
      source_key: "ninjaone.devices", title: "Device status", status: "warning",
      value: "2 offline", updated_at: new Date().toISOString(),
    };
    mocks.query.mockImplementation(async (table: string) => table === "docs-dash-tiles"
      ? { documents: [{ id: "devices", data: tile }], total: 1 }
      : { documents: [], total: 0 });
    const customIcon = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9j5QAAAABJRU5ErkJggg==";
    mocks.mutate.mockImplementation(async (reference: string, values: unknown) => reference === "functions/integration_sources.py::docs_integration_source_branding"
      ? { sources: { ninjaone: { name: "NinjaOne RMM", icon: customIcon } } }
      : undefined);
    renderApp("/org/org-1");
    const dashboard = await screen.findByRole("region", { name: "Status" });
    expect(within(dashboard).getByText("2 offline")).toBeVisible();
    expect(dashboard.querySelector("img")).toHaveAttribute("src", customIcon);
    expect(mocks.mutate).toHaveBeenCalledWith("functions/integration_sources.py::docs_integration_source_branding", { source_keys: ["ninjaone"] });
    expect(dashboard.querySelector('[data-status="warning"] svg')).toBeInTheDocument();
  });

  it("renders source-keyed integration cards with saved branding and keeps legacy values as text", async () => {
    mocks.get.mockImplementation(async (table: string) => table === "docs-assets"
      ? { id: "asset-1", data: {
        name: "Front desk", organization_id: "org-1", flexible_asset_type_id: "type-1", source_system: "ninjaone",
        traits: { hostname: "desk-01" },
        integration_cards: { ninjaone: {
          title: "NinjaOne", icon: "Monitor", updated_at: "2026-12-15T15:00:00Z",
          fields: { agent_version: { display: "Agent version", value: "v2" }, Patches: "0", Status: "<b>Offline</b>" },
        }, huntress: { title: "Huntress", icon: "Shield", fields: { Status: "Protected" } } },
      } }
      : { id: "type-1", data: { name: "Workstation" } });
    mocks.mutate.mockImplementation(async (reference: string) => reference === "functions/integration_sources.py::docs_integration_source_branding"
      ? { sources: { ninjaone: { name: "NinjaOne RMM", icon: "Activity" }, huntress: { name: "Huntress MDR", icon: "ShieldCheck" } } }
      : undefined);
    renderApp("/org/org-1/assets/type-1/asset-1");
    const card = await screen.findByRole("region", { name: "NinjaOne RMM" });
    expect(screen.getByRole("region", { name: "Huntress MDR" })).toBeVisible();
    expect(screen.getByText("desk-01")).toBeVisible();
    expect(screen.getByTitle("Synced from NinjaOne")).toBeVisible();
    expect(within(card).getByText("Synced from NinjaOne RMM")).toBeVisible();
    expect(within(card).getByText("v2")).toBeVisible();
    expect(within(card).getByText("0")).toBeVisible();
    expect(within(card).getByText("<b>Offline</b>")).toBeVisible();
    expect(card.querySelector("time")).toHaveAttribute("datetime", "2026-12-15T15:00:00.000Z");
    expect(within(card).getByText("Agent version")).toBeVisible();
    expect(mocks.mutate).toHaveBeenCalledWith("functions/integration_sources.py::docs_integration_source_branding", { source_keys: ["huntress", "ninjaone"] });
    expect(within(card).queryByRole("textbox")).toBeNull();
  });

  it("renders imported asset references as readable names rather than source JSON", async () => {
    mocks.get.mockImplementation(async (table: string) => table === "docs-assets"
      ? { id: "asset-1", data: { name: "Directory", organization_id: "org-1", flexible_asset_type_id: "type-1", traits: { servers: { type: "Configurations", values: [{ id: 12, name: "Domain controller" }, { id: 13, name: "Backup server" }] } } } }
      : { id: "type-1", data: { name: "Active Directory" } });
    renderApp("/org/org-1/assets/type-1/asset-1");
    // Linked traits resolve to the migrated records' stable ids and become links.
    const controller = await screen.findByRole("link", { name: "Domain controller" });
    expect(controller.getAttribute("href")).toMatch(/^\/org\/org-1\/configurations\/[0-9a-f-]{36}$/);
    expect(screen.getByRole("link", { name: "Backup server" })).toBeVisible();
    expect(screen.queryByText(/"resource-url"|"values":/)).not.toBeInTheDocument();
  });

  it("puts a reveal control on asset password fields, linked to their imported password", async () => {
    mocks.get.mockImplementation(async (table: string) => table === "docs-assets"
      ? { id: "asset-1", data: { name: "Office Wi-Fi", organization_id: "org-1", flexible_asset_type_id: "type-1", traits: { ssid: "Office", "pre-shared-key": "[REDACTED]" }, secret_fields: ["pre-shared-key"], secret_refs: { "pre-shared-key": "2002168" } } }
      : { id: "type-1", data: { name: "Wireless", fields: [{ "name-key": "ssid", name: "SSID", kind: "Text" }, { "name-key": "pre-shared-key", name: "Pre-Shared Key", kind: "Password" }] } });
    mocks.query.mockImplementation(async (table: string) => table === "docs-passwords"
      ? { documents: [{ id: "pw-1", data: { name: "Pre-Shared Key", organization_id: "org-1", source_id: "2002168", resource_type: "flexible-asset-traits", has_password: true } }], total: 1 }
      : { documents: [], total: 0 });
    renderApp("/org/org-1/assets/type-1/asset-1");
    expect(await screen.findByRole("button", { name: "Reveal password" })).toBeVisible();
    expect(screen.getByText("Pre-Shared Key")).toBeVisible();
    expect(screen.queryByText("[REDACTED]")).not.toBeInTheDocument();
    expect(mocks.query).toHaveBeenCalledWith("docs-passwords", expect.objectContaining({ where: { organization_id: "org-1", archived: false, resource_type: "flexible-asset-traits", source_id: { in: ["2002168"] } } }));
  });

  it("lists passwords IT Glue attached to a configuration with reveal controls", async () => {
    mocks.get.mockResolvedValue({ id: "config-1", data: { flexible_asset_type_id: CONFIGURATION_ASSET_TYPE_ID, organization_id: "org-1", source_system: "itglue", source_id: "7505674", name: "NAS" } });
    mocks.query.mockImplementation(async (table: string, options: { where?: Record<string, unknown> }) => table === "docs-passwords" && options.where?.resource_type === "configurations"
      ? { documents: [{ id: "pw-2", data: { name: "Root", username: "admin", organization_id: "org-1", resource_type: "configurations", resource_id: "7505674", has_password: true } }], total: 1 }
      : { documents: [], total: 0 });
    renderApp("/org/org-1/configurations/config-1");
    expect(await screen.findByRole("button", { name: "Reveal password" })).toBeVisible();
    expect(screen.getByText("Root")).toBeVisible();
  });

  it("links a named search result in the parent organization without requiring internal IDs", async () => {
    mocks.viewer = { is_superuser: false, roles: ["Bifrost Docs Editor"] };
    mocks.get.mockResolvedValue({ id: "config-1", data: { flexible_asset_type_id: CONFIGURATION_ASSET_TYPE_ID, organization_id: "org-1", source_system: "bifrost", name: "Edge firewall" } });
    mocks.query.mockImplementation(async (table: string) => table === "docs-documents"
      ? { documents: [{ id: "doc-target", data: { organization_id: "org-1", source_id: "source-target", name: "Recovery runbook" } }], total: 1 }
      : { documents: [], total: 0 });
    renderApp("/org/org-1/configurations/config-1");
    fireEvent.click(await screen.findByRole("button", { name: "Add related item" }));
    expect(screen.queryByLabelText("Target source ID")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Target Bifrost record ID")).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Search query"), { target: { value: "Recovery" } });
    fireEvent.click(await screen.findByRole("button", { name: "Link Recovery runbook" }));
    await waitFor(() => expect(mocks.insert).toHaveBeenCalledWith("docs-relationships", expect.objectContaining({
      organization_id: "org-1", source_type: "flexible_assets", source_destination_id: "config-1",
      target_type: "documents", target_source_id: "source-target", target_destination_id: "doc-target",
    })));
    const searchCalls = mocks.query.mock.calls.filter(([, options]) => options.where?.name?.contains === "Recovery");
    expect(searchCalls.length).toBeGreaterThan(0);
    expect(searchCalls.every(([, options]) => options.where.organization_id === "org-1")).toBe(true);
  });

  it("shows a related record's authorized name and links it without exposing source IDs", async () => {
    mocks.query.mockImplementation(async (table: string) => table === "docs-relationships"
      ? { documents: [{ id: "relationship-1", data: { target_type: "documents", target_source_id: "private-source-123", target_destination_id: "target-1", relationship_type: "related" } }], total: 1 }
      : { documents: [], total: 0 });
    mocks.get.mockImplementation(async (_table: string, id: string) => id === "target-1"
      ? { id, data: { organization_id: "org-other", name: "Disaster recovery runbook" } }
      : draft);
    renderApp("/org/org-1/documents/document-1");
    const link = await screen.findByRole("link", { name: "Disaster recovery runbook" });
    expect(link).toHaveAttribute("href", "/documents/target-1");
    expect(mocks.get).toHaveBeenCalledWith("docs-documents", "target-1", undefined);
    expect(screen.queryByText(/private-source-123/)).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Open record" })).not.toBeInTheDocument();
  });

  it.each(["missing", "denied", "wrong-record"])("keeps a %s related target unavailable without using raw source names", async (state) => {
    mocks.query.mockImplementation(async (table: string) => table === "docs-relationships"
      ? { documents: [{ id: "relationship-1", data: { target_type: "documents", target_source_id: "private-source-123", target_destination_id: "target-1", raw: { attributes: { name: "Private source name" } } } }], total: 1 }
      : { documents: [], total: 0 });
    mocks.get.mockImplementation(async (_table: string, id: string) => {
      if (id !== "target-1") return draft;
      if (state === "denied") throw new Error("403 access denied");
      return state === "missing" ? null : { id: "other-record", data: { organization_id: "org-other", name: "Wrong record name" } };
    });
    renderApp("/org/org-1/documents/document-1");
    const section = await findPanel("Related items");
    expect(await within(section).findByText(state === "denied" ? "Restricted document" : "Document unavailable")).toBeVisible();
    expect(within(section).queryByRole("link")).not.toBeInTheDocument();
    expect(within(section).queryByText(/private-source-123|Private source name|Wrong record name/)).not.toBeInTheDocument();
  });

  it("shows parent folder names in the folder catalog without a raw-ID column", async () => {
    mocks.query.mockImplementation(async (table: string) => table === "docs-document-folders"
      ? { documents: [{ id: "folder-1", data: { organization_id: "org-1", name: "Runbooks", parent_id: "parent-folder-123" } }], total: 1 }
      : { documents: [], total: 0 });
    mocks.get.mockResolvedValue({ id: "parent-folder-123", data: { organization_id: "org-1", name: "Operations" } });
    renderApp("/org/org-1/document-folders");
    const table = await screen.findByRole("table", { name: "Document folders" });
    expect(await within(table).findByRole("link", { name: "Operations" })).toHaveAttribute("href", "/document-folders/parent-folder-123");
    expect(within(table).queryByText("parent-folder-123")).not.toBeInTheDocument();
    expect(within(table).getByRole("columnheader", { name: "Parent folder" })).toBeVisible();
  });

  it("shows the named parent folder from a read scoped to the folder's organization", async () => {
    mocks.get.mockImplementation(async (_table: string, id: string) => id === "folder-1"
      ? { id, data: { organization_id: "org-1", name: "Runbooks", parent_id: "parent-folder-123" } }
      : { id, data: { organization_id: "org-1", name: "Operations" } });
    renderApp("/org/org-1/document-folders/folder-1");
    const link = await screen.findByRole("link", { name: "Operations" });
    expect(link).toHaveAttribute("href", "/document-folders/parent-folder-123");
    expect(mocks.get).toHaveBeenCalledWith("docs-document-folders", "parent-folder-123", "org-1");
    expect(screen.queryByText("parent-folder-123")).not.toBeInTheDocument();
    expect(screen.queryByText("Parent folder ID")).not.toBeInTheDocument();
  });

  it.each(["missing", "denied", "wrong-organization"])("keeps a %s parent folder unavailable", async (state) => {
    mocks.get.mockImplementation(async (_table: string, id: string) => {
      if (id === "folder-1") return { id, data: { organization_id: "org-1", name: "Runbooks", parent_id: "private-parent-123" } };
      if (state === "denied") throw new Error("403 access denied");
      return state === "missing" ? null : { id, data: { organization_id: "org-other", name: "Foreign private folder" } };
    });
    renderApp("/org/org-1/document-folders/folder-1");
    expect(await screen.findByText(state === "denied" ? "Restricted folder" : "Folder unavailable")).toBeVisible();
    expect(screen.queryByRole("link", { name: "Foreign private folder" })).not.toBeInTheDocument();
    expect(screen.queryByText("private-parent-123")).not.toBeInTheDocument();
  });

  it("confirms relationship removal before deleting the mapping", async () => {
    mocks.viewer = { is_superuser: false, roles: ["Bifrost Docs Editor"] };
    mocks.query.mockImplementation(async (table: string) => table === "docs-relationships"
      ? { documents: [{ id: "relationship-1", data: { target_type: "documents", target_source_id: "related-1", relationship_type: "related" } }], total: 1 }
      : { documents: [], total: 0 });
    renderApp("/documents/document-1");

    const relationship = (await screen.findByText("Document unavailable")).closest("li");
    expect(relationship).not.toBeNull();
    expect(within(relationship!).getByRole("button", { name: "Edit relationship to Document unavailable" })).toBeInTheDocument();
    fireEvent.click(within(relationship!).getByRole("button", { name: "Remove relationship to Document unavailable" }));

    let confirmation = await screen.findByRole("dialog", { name: "Remove related item?" });
    expect(mocks.delete).not.toHaveBeenCalled();
    // Escape on a native modal dialog arrives as a cancel event.
    fireEvent(confirmation, new Event("cancel", { cancelable: true }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Remove related item?" })).not.toBeInTheDocument());
    expect(panel("Related items")).toBeVisible();
    expect(mocks.delete).not.toHaveBeenCalled();
    fireEvent.click(within(relationship!).getByRole("button", { name: "Remove relationship to Document unavailable" }));
    confirmation = await screen.findByRole("dialog", { name: "Remove related item?" });
    fireEvent.click(within(confirmation).getByRole("button", { name: "Remove relationship" }));
    expect(mocks.delete).toHaveBeenCalledWith("docs-relationships", "relationship-1");
  });

  it("renders the global view with cross-organization cards", async () => {
    mocks.query.mockImplementation(async () => ({ documents: [], total: 4 }));
    renderApp("/global");

    await screen.findByRole("heading", { name: "Global view" });
    expect(screen.getAllByText("4")[0]).toBeInTheDocument();
  });

  it("renders the organization directory", async () => {
    renderApp("/organizations");

    await screen.findByRole("heading", { level: 1, name: "Organizations" });
    const search = screen.getByRole("searchbox", { name: "Search organizations" });
    expect(await screen.findByRole("button", { name: "Northern Star" })).toBeInTheDocument();
    fireEvent.change(search, { target: { value: "zzz" } });
    expect(screen.getByText("No organizations match “zzz”.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Northern Star" })).not.toBeInTheDocument();
  });

  it("renders settings sections for administrators", async () => {
    mocks.viewer = { is_superuser: false, roles: ["Bifrost Docs Administrator"] };
    renderApp("/settings");

    await screen.findByRole("heading", { name: "Settings" });
    expect(screen.getByRole("link", { name: "Knowledge & agent" })).toHaveAttribute("href", "/settings/knowledge");
  });
});

describe("document folder catalog status", () => {
  afterEach(cleanup);
  it("labels a retained document's missing folder as unavailable once the catalog settles", async () => {
    mocks.query.mockImplementation(async (table: string) => table === "docs-document-folders"
      ? { documents: [], total: 0 }
      : { documents: [{ id: "document-with-missing-folder", data: { name: "Retained document", folder_id: "missing-folder", organization_id: "org-1", source_system: "itglue" } }], total: 1 });

    renderApp("/org/org-1/documents");

    expect(await screen.findByText("Retained document")).toBeInTheDocument();
    expect((await screen.findAllByText(/Folder unavailable/)).length).toBeGreaterThan(0);
    expect(screen.queryByText(/Loading folder…/)).not.toBeInTheDocument();
    expect(mocks.query).toHaveBeenCalledWith("docs-documents", expect.objectContaining({ limit: 25, where: { organization_id: "org-1", archived: { ne: true } } }));
  });

  it("keeps the folder cell loading while its scoped catalog request is pending", async () => {
    let resolveFolders!: (value: { documents: never[]; total: number }) => void;
    const folders = new Promise<{ documents: never[]; total: number }>((resolve) => { resolveFolders = resolve; });
    mocks.query.mockImplementation((table: string) => table === "docs-document-folders"
      ? folders
      : Promise.resolve({ documents: [{ id: "document-with-pending-folder", data: { name: "Pending document", folder_id: "pending-folder", organization_id: "org-1", source_system: "itglue" } }], total: 1 }));

    renderApp("/org/org-1/documents");

    expect(await screen.findByText("Pending document")).toBeInTheDocument();
    expect(screen.getAllByText(/Loading folder…/).length).toBeGreaterThan(0);
    resolveFolders({ documents: [], total: 0 });
    expect((await screen.findAllByText(/Folder unavailable/)).length).toBeGreaterThan(0);
    expect(screen.queryByText(/Loading folder…/)).not.toBeInTheDocument();
  });
});
