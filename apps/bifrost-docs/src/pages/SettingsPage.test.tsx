import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const context = vi.hoisted(() => ({ solutionId: "solution-1" as string | null }));
const mocks = vi.hoisted(() => ({ query: vi.fn(), get: vi.fn(), insert: vi.fn(), update: vi.fn(), delete: vi.fn(), mutate: vi.fn() }));
vi.mock("bifrost", () => ({ useBifrostContext: () => context, tables: { query: mocks.query, get: mocks.get, insert: mocks.insert, update: mocks.update, delete: mocks.delete }, useWorkflowMutation: () => ({ loading: false, mutate: mocks.mutate }) }));
vi.mock("@/components/ConfigurationTaxonomy", () => ({ ConfigurationTaxonomyAdmin: () => null }));
vi.mock("@/components/layout/useDocsOrganizations", () => ({ useDocsOrganizations: () => ({ organizations: [], organizationId: "", setOrganizationId: vi.fn(), loading: false }) }));
vi.mock("@/lib/table-realtime", () => ({ useTableInvalidation: vi.fn() }));

import { normalizeSettingsPath, SettingsRoutes } from "./SettingsPage";
afterEach(cleanup);
beforeEach(() => { context.solutionId = "solution-1"; mocks.query.mockReset(); mocks.mutate.mockReset(); mocks.query.mockResolvedValue({ table_id: "asset-types", documents: [], total: 0 }); mocks.mutate.mockResolvedValue({ type_id: "type-1" }); });

function renderBackup(isPlatformAdmin = true) {
  return render(<MemoryRouter initialEntries={["/settings/backup"]}><Routes><Route path="/settings/*" element={<SettingsRoutes isAdmin isPlatformAdmin={isPlatformAdmin} />} /></Routes></MemoryRouter>);
}

describe("settings path aliases", () => {
  it("keeps legacy AI and exports routes available through current settings sections", () => {
    expect(normalizeSettingsPath("/settings/ai")).toBe("/settings/knowledge");
    expect(normalizeSettingsPath("/settings/exports")).toBe("/settings/backup");
    expect(normalizeSettingsPath("/settings/unknown")).toBe("/settings/unknown");
  });
});

describe("backup scope", () => {
  it("opens the host-supplied Solution's native export screen for platform administrators", () => {
    context.solutionId = "another-install";
    renderBackup();
    expect(screen.getByRole("link", { name: "Manage backups" })).toHaveAttribute("href", "/solutions/another-install?tab=exports");
    expect(screen.getByText(/Include Table data and Solution-owned files/i)).toBeInTheDocument();
  });

  it("keeps platform backup actions unavailable to Docs-only administrators", () => {
    renderBackup(false);
    expect(screen.queryByRole("link", { name: "Manage backups" })).not.toBeInTheDocument();
    expect(screen.getByText(/Backups are managed by a Bifrost platform administrator/i)).toBeInTheDocument();
  });

  it("shows an actionable unavailable state when the host has no owning Solution", () => {
    context.solutionId = null;
    renderBackup();
    expect(screen.queryByRole("link", { name: "Manage backups" })).not.toBeInTheDocument();
    expect(screen.getByText(/Open Docs from its installed Solution/i)).toBeInTheDocument();
  });

  it("explains what a Docs backup restores and what must be prepared in the destination", () => {
    renderBackup();

    expect(screen.getByText(/Docs tables, record links, managed files, and Docs-wide configuration/i)).toBeInTheDocument();
    expect(screen.getByText(/Accounts, organizations, roles, and integration connections aren't included/i)).toBeInTheDocument();
    expect(screen.getByText(/Set them up in the destination and reconnect integrations before recovery/i)).toBeInTheDocument();
  });
});

describe("compact settings navigation", () => {
  it("selects named sections, follows aliases and updates the displayed content", () => {
    function CurrentPath() { return <output aria-label="Settings path">{useLocation().pathname}</output>; }
    render(<MemoryRouter initialEntries={["/settings/exports"]}><CurrentPath /><Routes><Route path="/settings/*" element={<SettingsRoutes isAdmin />} /></Routes></MemoryRouter>);
    const sections = screen.getByRole("combobox", { name: "Settings section" });
    expect(sections).toHaveTextContent("Backup & recovery");
    expect(screen.getByText("Bifrost Docs backup")).toBeInTheDocument();
    fireEvent.click(sections);
    fireEvent.click(screen.getByRole("option", { name: "Asset types" }));
    expect(screen.getByLabelText("Settings path")).toHaveTextContent("/settings/custom-asset-types");
    expect(screen.queryByText("Bifrost Docs backup")).not.toBeInTheDocument();
    expect(sections).toHaveTextContent("Asset types");
    fireEvent.click(sections);
    fireEvent.click(screen.getByRole("option", { name: "Backup & recovery" }));
    expect(screen.getByText("Bifrost Docs backup")).toBeInTheDocument();
  });
});

describe("integration sources", () => {
  it("lets provider administrators update discovered source branding", async () => {
    mocks.mutate.mockResolvedValueOnce({ sources: [{ source_key: "ninjaone", name: "NinjaOne", icon: "Activity", asset_count: 12, tile_count: 2 }] })
      .mockResolvedValueOnce({ source_key: "ninjaone", name: "Device management", icon: "Activity", asset_count: 12, tile_count: 2 });
    render(<MemoryRouter initialEntries={["/settings/integration-sources"]}><Routes><Route path="/settings/*" element={<SettingsRoutes isAdmin isPlatformAdmin />} /></Routes></MemoryRouter>);
    expect(await screen.findByRole("heading", { name: "Edit source" })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Display name"), { target: { value: "Device management" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(mocks.mutate).toHaveBeenLastCalledWith({ source_key: "ninjaone", name: "Device management", icon: "Activity" }));
    expect(screen.getByText(/Applies to 12 assets and 2 tiles/i)).toBeInTheDocument();
  });
  it("keeps integration sources available to the provider-wrapped settings route", async () => {
    mocks.mutate.mockResolvedValueOnce({ sources: [] });
    render(<MemoryRouter initialEntries={["/settings/integration-sources"]}><Routes><Route path="/settings/*" element={<SettingsRoutes isAdmin />} /></Routes></MemoryRouter>);
    expect(await screen.findByText("No integration sources")).toBeInTheDocument();
  });
});

describe("navigation settings", () => {
  it("lets provider administrators create and save ordered navigation sections", async () => {
    mocks.mutate.mockResolvedValueOnce({
      sections: [{ id: "core", name: "Core", items: ["documents"] }],
      unsectioned: ["passwords", "locations", "domains", "ssl-certificates", "racks"],
      can_edit: true,
      default_section_id: "",
    }).mockResolvedValueOnce({
      sections: [{ id: "core", name: "Core", items: ["documents"] }, { id: "support", name: "Support", items: [] }],
      unsectioned: ["passwords", "locations", "domains", "ssl-certificates", "racks"],
      can_edit: true,
      default_section_id: "",
    });
    render(<MemoryRouter initialEntries={["/settings/navigation"]}><Routes><Route path="/settings/*" element={<SettingsRoutes isAdmin isPlatformAdmin />} /></Routes></MemoryRouter>);

    expect(await screen.findByRole("heading", { name: "Navigation sections" })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("New section name"), { target: { value: "Support" } });
    fireEvent.click(screen.getByRole("button", { name: "Add section" }));
    fireEvent.click(screen.getByRole("button", { name: "Save navigation" }));

    await waitFor(() => expect(mocks.mutate).toHaveBeenLastCalledWith({
      sections: [{ id: "core", name: "Core", items: ["documents"] }, { id: expect.any(String), name: "Support", items: [] }],
      unsectioned: ["passwords", "locations", "domains", "ssl-certificates", "racks"],
    }));
  });
});

describe("custom asset type templates", () => {
  it("copies a field from a later page of shared types into the new draft", async () => {
    const legacyFirewall = {
      id: "legacy-firewall",
      data: {
        name: "Legacy firewall",
        active: false,
        source_system: "itglue",
        fields: [
          { id: "glue-field", attributes: {
            "name-key": "deployment_mode", name: "Deployment mode", kind: "Dropdown",
            required: true, "show-in-list": true, "default-value": "Standalone",
            options: ["Standalone", "High availability"],
          } },
          { attributes: { "name-key": "credential", name: "Credential", kind: "Password" } },
        ],
      },
    };
    mocks.query.mockImplementation(async (_table, { offset, limit }) => ({
      table_id: "asset-types",
      documents: offset === 0
        ? Array.from({ length: limit }, (_, index) => ({ id: `type-${index}`, data: { name: `Existing type ${index}` } }))
        : [legacyFirewall],
    }));
    render(<MemoryRouter initialEntries={["/settings/custom-asset-types"]}><Routes><Route path="/settings/*" element={<SettingsRoutes isAdmin />} /></Routes></MemoryRouter>);

    fireEvent.click(screen.getByRole("button", { name: "New asset type" }));
    const picker = screen.getByRole("button", { name: "Add field" });
    fireEvent.click(picker);
    fireEvent.click(screen.getByRole("option", { name: "Blank field" }));
    expect(screen.getByLabelText("Field name")).toHaveValue("");
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));

    fireEvent.click(picker);
    const search = screen.getByRole("searchbox", { name: "Search existing fields" });
    fireEvent.change(search, { target: { value: "legacy firewall" } });
    const template = await screen.findByRole("option", { name: /Deployment mode.*Legacy firewall/ });
    expect(screen.queryByRole("option", { name: /Credential/ })).not.toBeInTheDocument();
    fireEvent.click(template);
    expect(picker).toHaveFocus();

    expect(screen.getByLabelText("Options")).toHaveValue("Standalone\nHigh availability");
    expect(mocks.mutate).not.toHaveBeenCalled();
    fireEvent.click(picker);
    expect(screen.getByRole("option", { name: /Deployment mode.*Key already in use/ })).toBeDisabled();
    fireEvent.keyDown(screen.getByRole("searchbox", { name: "Search existing fields" }), { key: "Escape" });
    fireEvent.change(screen.getByLabelText("Type name"), { target: { value: "Branch firewall" } });
    fireEvent.change(screen.getByLabelText("Field name"), { target: { value: "Deployment" } });
    fireEvent.click(screen.getByRole("button", { name: "Save asset type" }));

    await waitFor(() => expect(mocks.mutate).toHaveBeenCalledWith({
      action: "create",
      request_id: expect.any(String),
      values: {
        name: "Branch firewall", icon: "", active: true,
        fields: [{
          key: "deployment_mode", name: "Deployment", type: "select", required: true,
          show_in_list: true, default_value: "Standalone", options: ["Standalone", "High availability"],
        }],
      },
    }));
  });

  it("previews portable JSON before downloading and allows cancellation without a write", async () => {
    mocks.query.mockResolvedValue({ table_id: "asset-types", total: 1, documents: [
      { id: "private-id", data: { name: "Switch", source_system: "bifrost", fields: [
        { key: "model", name: "Model", type: "text", default_value: "Check this default" },
      ] } },
    ] });
    render(<MemoryRouter initialEntries={["/settings/custom-asset-types"]}><Routes><Route path="/settings/*" element={<SettingsRoutes isAdmin />} /></Routes></MemoryRouter>);
    fireEvent.click(await screen.findByRole("button", { name: "Export JSON" }));
    const preview = screen.getByText(/Check this default/);
    expect(preview).not.toHaveTextContent("private-id");
    expect(screen.getByRole("button", { name: "Download JSON" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(mocks.mutate).not.toHaveBeenCalled();
  });

  it("opens a bundled template as an editable local copy and creates it through the shared workflow", async () => {
    render(<MemoryRouter initialEntries={["/settings/custom-asset-types"]}><Routes><Route path="/settings/*" element={<SettingsRoutes isAdmin />} /></Routes></MemoryRouter>);

    fireEvent.click(await screen.findByRole("button", { name: "From template" }));
    fireEvent.click(screen.getByRole("button", { name: "Use Firewall template" }));
    const name = screen.getByLabelText("Type name");
    expect(name).toHaveValue("Firewall");
    fireEvent.change(name, { target: { value: "Edge Firewall" } });
    fireEvent.click(screen.getByRole("button", { name: "Save asset type" }));

    await waitFor(() => expect(mocks.mutate).toHaveBeenCalledWith(expect.objectContaining({
      action: "create",
      values: expect.objectContaining({ name: "Edge Firewall", active: true }),
    })));
  });
});
