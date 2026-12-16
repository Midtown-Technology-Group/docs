import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ mutate: new Map<string, ReturnType<typeof vi.fn>>() }));
vi.mock("bifrost", () => ({
  tables: { query: vi.fn().mockResolvedValue({ documents: [] }) },
  useWorkflowMutation: (reference: string) => ({ loading: false, mutate: mocks.mutate.get(reference) ?? vi.fn() }),
}));
vi.mock("@/components/layout/useDocsOrganizations", () => ({
  useDocsOrganizations: () => ({ organizations: [{ id: "org-a", name: "Alpha" }, { id: "org-b", name: "Beta" }] }),
}));

import { STAFF_WORKFLOWS, StaffAccessSettings, type StaffMember } from "./StaffAccessSettings";

const staff: StaffMember[] = [
  { id: "admin-1", name: "Avery Admin", role: "Bifrost Docs Administrator", unlimited: true, type_keys: null, organization_ids: null },
  { id: "tech-1", name: "Taylor Tech", role: "Bifrost Docs Editor", unlimited: false, type_keys: null, organization_ids: null },
  { id: "reader-1", name: "Riley Reader", role: "Bifrost Docs Reader", unlimited: false, type_keys: ["documents"], organization_ids: ["org-a"] },
];

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) { this.removeAttribute("open"); };
});
beforeEach(() => {
  mocks.mutate.clear();
  mocks.mutate.set(STAFF_WORKFLOWS.overview, vi.fn().mockResolvedValue({ staff }));
  mocks.mutate.set(STAFF_WORKFLOWS.set, vi.fn().mockResolvedValue({}));
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe("Staff access settings", () => {
  it("lists staff in a table, shows administrators with full access and summarises limits", async () => {
    render(<StaffAccessSettings />);
    const admin = (await screen.findByText("Avery Admin")).closest("tr")!;
    expect(within(admin).getByText("Full access")).toBeInTheDocument();
    expect(within(admin).queryByRole("button", { name: /Edit access/ })).not.toBeInTheDocument();
    const tech = screen.getByText("Taylor Tech").closest("tr")!;
    expect(within(tech).getByText("All record types")).toBeInTheDocument();
    expect(within(tech).getByText("All organizations")).toBeInTheDocument();
    const reader = screen.getByText("Riley Reader").closest("tr")!;
    expect(within(reader).getByText("Documents")).toBeInTheDocument();
    expect(within(reader).getByText("Alpha")).toBeInTheDocument();
  });

  it("filters by name and role", async () => {
    render(<StaffAccessSettings />);
    await screen.findByText("Avery Admin");
    fireEvent.change(screen.getByLabelText("Search"), { target: { value: "riley" } });
    expect(screen.queryByText("Avery Admin")).not.toBeInTheDocument();
    expect(screen.getByText("Riley Reader")).toBeInTheDocument();
  });

  it("saves a record-type limit and leaves organizations unlimited", async () => {
    render(<StaffAccessSettings />);
    fireEvent.click(await screen.findByRole("button", { name: "Edit access for Taylor Tech" }));
    fireEvent.click(screen.getByRole("switch", { name: "Limit record types" }));
    fireEvent.click(screen.getByLabelText("Documents"));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(mocks.mutate.get(STAFF_WORKFLOWS.set)).toHaveBeenCalledWith({ user_id: "tech-1", type_keys: ["documents"], organization_ids: null }));
    expect(await screen.findByText("Access saved for Taylor Tech.")).toBeInTheDocument();
  });
});
