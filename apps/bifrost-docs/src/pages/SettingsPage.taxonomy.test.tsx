import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ query: vi.fn(), subscribe: vi.fn(() => vi.fn()) }));
vi.mock("bifrost", () => ({ tables: mocks, useWorkflowMutation: () => ({ loading: false, mutate: vi.fn() }) }));
vi.mock("@/components/layout/useDocsOrganizations", () => ({ useDocsOrganizations: () => ({ organizations: [{ id: "org-a", name: "Organization A" }], organizationId: "org-a", setOrganizationId: vi.fn(), loading: false }) }));

import { CONFIGURATION_ASSET_TYPE_ID } from "@/lib/catalog";
import { SettingsRoutes } from "./SettingsPage";
afterEach(() => { cleanup(); mocks.query.mockReset(); mocks.subscribe.mockClear(); });

function renderTypes() {
  mocks.query.mockResolvedValue({ table_id: "types", documents: [
    { id: CONFIGURATION_ASSET_TYPE_ID, data: { name: "Configurations", source_system: "bifrost", fields: [] } },
    { id: "type-2", data: { name: "Licenses", source_system: "bifrost", fields: [] } },
  ], total: 2 });
  return render(<MemoryRouter initialEntries={["/settings/custom-asset-types"]}><Routes><Route path="/settings/*" element={<SettingsRoutes isAdmin />} /></Routes></MemoryRouter>);
}

describe("shared asset type settings", () => {
  it("lists both types together with no separate configuration taxonomy", async () => {
    renderTypes();
    expect(await screen.findByText("Configurations")).toBeVisible();
    expect(screen.getByText("Licenses")).toBeVisible();
    expect(screen.getByRole("button", { name: "New asset type" })).toBeVisible();
    expect(screen.queryByRole("link", { name: "Configuration statuses" })).toBeNull();
    expect(mocks.query).toHaveBeenCalledWith("docs-flexible-asset-types", expect.objectContaining({ order_by: "name" }));
  });

  it("opens the same field editor for either type", async () => {
    renderTypes();
    const edit = await screen.findAllByRole("button", { name: "Edit" });
    expect(edit).toHaveLength(2);
    fireEvent.click(edit[0]);
    expect(await screen.findByText("Edit Configurations")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click((await screen.findAllByRole("button", { name: "Edit" }))[1]);
    expect(await screen.findByText("Edit Licenses")).toBeVisible();
  });
});
