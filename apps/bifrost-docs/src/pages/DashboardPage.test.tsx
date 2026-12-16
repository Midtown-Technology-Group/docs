import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  user: { name: "Avery Quinn" } as { name?: string } | undefined,
  setOrganizationId: vi.fn(),
  docs: {
    organizations: [{ id: "org-b", name: "Beacon Health" }, { id: "org-a", name: "Northern Star" }],
    mode: { kind: "picker" } as { kind: "picker" } | { kind: "fixed"; organizationId: string },
    loading: false,
    error: "",
  },
  recent: [] as Array<{ id: string; kind: string; name: string; organizationId: string; visitedAt: number }>,
}));

vi.mock("bifrost", () => ({ useBifrostContext: () => ({ user: mocks.user }) }));
vi.mock("@/components/layout/useDocsOrganizations", () => ({
  useDocsOrganizations: () => ({ ...mocks.docs, setOrganizationId: mocks.setOrganizationId, retry: vi.fn() }),
}));
vi.mock("@/components/layout/recentRecords", () => ({ useRecentRecords: () => mocks.recent }));

import { DashboardPage } from "./DashboardPage";

function renderDashboard() {
  return render(<MemoryRouter initialEntries={["/"]}><Routes>
    <Route path="/" element={<DashboardPage />} />
    <Route path="/org/:orgId" element={<p>Organization home</p>} />
  </Routes></MemoryRouter>);
}

beforeEach(() => {
  mocks.user = { name: "Avery Quinn" };
  mocks.docs = { ...mocks.docs, mode: { kind: "picker" }, loading: false, error: "" };
  mocks.recent = [
    { id: "org-a", kind: "organizations", name: "Old name", organizationId: "org-a", visitedAt: 3 },
    { id: "doc-a", kind: "documents", name: "VPN runbook", organizationId: "org-a", visitedAt: 2 },
  ];
  mocks.setOrganizationId.mockReset();
});
afterEach(cleanup);

describe("DashboardPage", () => {
  it("welcomes staff by first name and offers recent items under their current organization name", () => {
    renderDashboard();

    expect(screen.getByRole("heading", { level: 1, name: "Welcome back, Avery" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Search all documentation/ })).toBeInTheDocument();
    const recent = screen.getByRole("heading", { name: "Jump back in" }).closest("section")!;
    const item = within(recent).getByRole("link", { name: /VPN runbook/ });
    expect(item).toHaveAttribute("href", "/org/org-a/documents/doc-a");
    expect(item).toHaveTextContent("Northern Star");
    expect(within(recent).queryByText("Old name")).not.toBeInTheDocument();
  });

  it("lists recently opened organizations first in the launcher and opens one", () => {
    renderDashboard();

    const directory = document.querySelector(".org-directory") as HTMLElement;
    expect(within(directory).getAllByRole("button").map(button => button.textContent)).toEqual(["NSNorthern Star", "BHBeacon Health"]);
    fireEvent.click(within(directory).getByRole("button", { name: "Northern Star" }));
    expect(mocks.setOrganizationId).toHaveBeenCalledWith("org-a");
    expect(screen.getByText("Organization home")).toBeInTheDocument();
  });

  it("filters organizations and opens the first match with Enter", () => {
    renderDashboard();

    const search = screen.getByRole("searchbox", { name: "Search organizations" });
    fireEvent.change(search, { target: { value: "beacon" } });
    expect(screen.queryByRole("button", { name: "Northern Star" })).not.toBeInTheDocument();
    fireEvent.keyDown(search, { key: "Enter" });
    expect(mocks.setOrganizationId).toHaveBeenCalledWith("org-b");
  });

  it("omits recent items before any visits and greets without a name", () => {
    mocks.recent = [];
    mocks.user = undefined;
    renderDashboard();

    expect(screen.getByRole("heading", { level: 1, name: "Welcome back" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Jump back in" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Beacon Health" })).toBeInTheDocument();
  });

  it("sends a customer with a fixed organization straight to its home", () => {
    mocks.docs = { ...mocks.docs, mode: { kind: "fixed", organizationId: "org-a" } };
    renderDashboard();

    expect(screen.getByText("Organization home")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: /Welcome back/ })).not.toBeInTheDocument();
  });
});
