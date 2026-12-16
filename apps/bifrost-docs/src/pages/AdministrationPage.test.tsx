import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

const org = vi.hoisted(() => ({ isProvider: true }));
vi.mock("@/components/layout/useDocsOrganizations", () => ({ useDocsOrganizations: () => org }));

import { AdministrationPage } from "./AdministrationPage";

afterEach(cleanup);

describe("Administration page", () => {
  it("lists every admin section for provider staff", () => {
    org.isProvider = true;
    render(<MemoryRouter><AdministrationPage /></MemoryRouter>);
    expect(screen.getByRole("heading", { name: "Administration" })).toBeInTheDocument();
    const nav = screen.getByRole("navigation", { name: "Administration sections" });
    expect(within(nav).getByRole("link", { name: /Data operations/ })).toHaveAttribute("href", "/migration");
    expect(within(nav).getByRole("link", { name: /Asset types/ })).toHaveAttribute("href", "/settings/custom-asset-types");
    expect(within(nav).getByRole("link", { name: /Runbooks/ })).toHaveAttribute("href", "/runbook");
    expect(within(nav).getByRole("link", { name: /Audit trail/ })).toHaveAttribute("href", "/global/audit-trail");
    expect(within(nav).getByRole("link", { name: /Settings/ })).toHaveAttribute("href", "/settings");
  });

  it("shows customer administrators only exports, runbooks and their own audit trail", () => {
    org.isProvider = false;
    render(<MemoryRouter><AdministrationPage /></MemoryRouter>);
    const nav = screen.getByRole("navigation", { name: "Administration sections" });
    expect(within(nav).getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual(["/exports", "/runbook", "/audit-trail"]);
  });
});
