import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ mutate: new Map<string, ReturnType<typeof vi.fn>>() }));
vi.mock("bifrost", () => ({
  tables: { query: vi.fn().mockResolvedValue({ documents: [] }) },
  useWorkflowMutation: (reference: string) => ({ loading: false, mutate: mocks.mutate.get(reference) ?? vi.fn() }),
}));

import { AccessSettings, CUSTOMER_ACCESS_WORKFLOWS, groupAssetTypes, TypePicker, type AssetTypeRow, type CustomerOrg } from "./AccessSettings";
import { CONFIGURATION_ASSET_TYPE_ID } from "@/lib/catalog";

const EVERYTHING = [CONFIGURATION_ASSET_TYPE_ID, "documents", "domains", "flexible-assets:*", "locations", "passwords", "ssl-certificates"];
const orgs: CustomerOrg[] = [
  { id: "org-a", name: "Alpha", mode: "default", type_keys: EVERYTHING },
  { id: "org-b", name: "Beta", mode: "custom", type_keys: ["documents"] },
];

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) { this.removeAttribute("open"); };
});
beforeEach(() => {
  mocks.mutate.clear();
  mocks.mutate.set(CUSTOMER_ACCESS_WORKFLOWS.defaults, vi.fn().mockResolvedValue({ default_types: EVERYTHING, organizations: orgs }));
  mocks.mutate.set(CUSTOMER_ACCESS_WORKFLOWS.overview, vi.fn().mockResolvedValue({ grants: [], users: [] }));
  for (const key of ["setDefault", "useDefault", "reset", "set"] as const) mocks.mutate.set(CUSTOMER_ACCESS_WORKFLOWS[key], vi.fn().mockResolvedValue({ organizations: 2, applied_to: 1, personal_grants_removed: 0 }));
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe("Customer access settings", () => {
  it("shows the default and which organizations follow it", async () => {
    render(<AccessSettings />);
    expect(await screen.findByText("1 of 2 organizations use the default · 1 customized")).toBeInTheDocument();
    expect(within(screen.getByText("Alpha").closest("tr")!).getByText("Default")).toBeInTheDocument();
    expect(within(screen.getByText("Beta").closest("tr")!).getByText("Custom")).toBeInTheDocument();
  });

  it("returns a customized organization to the default", async () => {
    render(<AccessSettings />);
    fireEvent.click(await screen.findByRole("button", { name: "Edit access for Beta" }));
    fireEvent.click(screen.getByRole("switch", { name: "Use the customer default" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(mocks.mutate.get(CUSTOMER_ACCESS_WORKFLOWS.useDefault)).toHaveBeenCalledWith({ organization_id: "org-b" }));
  });

  it("resets every organization after confirmation", async () => {
    render(<AccessSettings />);
    fireEvent.click(await screen.findByRole("button", { name: "Reset all organizations" }));
    const dialog = screen.getByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Reset all organizations" }));
    await waitFor(() => expect(mocks.mutate.get(CUSTOMER_ACCESS_WORKFLOWS.reset)).toHaveBeenCalledWith({ remove_personal_grants: false }));
  });

  it("shows one chip per custom asset type, not one per organization's copy", () => {
    const rows: AssetTypeRow[] = [
      { id: "ad-a", name: "Active Directory", organizationId: "org-a", key: "itglue:1" },
      { id: "ad-b", name: "Active Directory", organizationId: "org-b", key: "itglue:1" },
      { id: "fs-a", name: "File Share", organizationId: "org-a", key: "itglue:2" },
      { id: CONFIGURATION_ASSET_TYPE_ID, name: "Configurations", organizationId: "", key: CONFIGURATION_ASSET_TYPE_ID },
    ];
    expect(groupAssetTypes(rows).map(group => [group.name, group.typeIds])).toEqual([["Active Directory", ["ad-a", "ad-b"]], ["Configurations", [CONFIGURATION_ASSET_TYPE_ID]], ["File Share", ["fs-a"]]]);
    expect(groupAssetTypes(rows, "org-b").map(group => group.typeIds)).toEqual([["ad-b"], [CONFIGURATION_ASSET_TYPE_ID]]);
    const onChange = vi.fn();
    render(<TypePicker value={new Set()} onChange={onChange} assetTypes={rows} />);
    expect(screen.getAllByText("Active Directory")).toHaveLength(1);
    fireEvent.click(screen.getByRole("checkbox", { name: "Active Directory" }));
    expect([...onChange.mock.calls[0][0]]).toEqual(["ad-a", "ad-b"]);
    fireEvent.click(screen.getByRole("checkbox", { name: "Configurations" }));
    expect([...onChange.mock.calls[1][0]]).toEqual([CONFIGURATION_ASSET_TYPE_ID]);
  });
});
