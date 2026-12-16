import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ mutate: vi.fn(), status: { state: "required", can_run: true, phase: "prepare", processed: 0, total: 10 } }));
vi.mock("@/lib/data", () => ({
  clearDataCache: vi.fn(),
  useWorkflowMutation: (reference: string) => ({ mutate: (params: Record<string, unknown>) => mocks.mutate(reference, params), loading: false }),
}));

import { DocsUpgradeGate } from "./DocsUpgradeGate";

afterEach(() => { cleanup(); mocks.mutate.mockReset(); mocks.status = { state: "required", can_run: true, phase: "prepare", processed: 0, total: 10 }; });

describe("DocsUpgradeGate", () => {
  it("never flashes a migration prompt on an empty install", async () => {
    mocks.mutate.mockResolvedValue({ ...mocks.status, state: "complete", can_run: false });
    render(<DocsUpgradeGate><div>Application content</div></DocsUpgradeGate>);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(await screen.findByText("Application content")).toBeVisible();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(mocks.mutate).toHaveBeenCalledTimes(1);
  });

  it("blocks the application, starts an admin-approved upgrade, and exposes progress", async () => {
    mocks.mutate.mockImplementation(async (ref: string) => ref.endsWith("docs_upgrade_status") ? mocks.status : {});
    render(<DocsUpgradeGate><div>Application content</div></DocsUpgradeGate>);

    expect(await screen.findByRole("dialog", { name: "Bifrost Docs upgrade required" })).toBeVisible();
    expect(screen.queryByText("Application content")).not.toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    fireEvent.click(screen.getByRole("dialog").parentElement!);
    mocks.status = { ...mocks.status, state: "running", phase: "Copying configurations", processed: 4 };
    fireEvent.click(screen.getByRole("button", { name: "Upgrade now" }));
    expect(await screen.findByRole("progressbar", { name: "Copying configurations" })).toHaveAttribute("aria-valuenow", "40");
    await waitFor(() => expect(mocks.mutate).toHaveBeenCalledWith("functions/upgrade.py::docs_run_upgrade", {}));
  });

  it("shows persisted link counts independently of the asset copy counter", async () => {
    mocks.mutate.mockResolvedValue({ ...mocks.status, state: "running", phase: "Updating links",
      processed: 5, step: 3, step_processed: 3, step_total: 12 });
    render(<DocsUpgradeGate>Docs</DocsUpgradeGate>);
    expect(await screen.findByText("Step 3 of 7")).toBeVisible();
    expect(screen.getByText("3 of 12 · 25%")).toBeVisible();
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "25");
  });

  it("avoids a frozen percentage on legacy workers with no permission counts", async () => {
    mocks.mutate.mockResolvedValue({ ...mocks.status, state: "running", phase: "Migrating permissions", processed: 5 });
    render(<DocsUpgradeGate>Docs</DocsUpgradeGate>);
    expect(await screen.findByRole("progressbar")).not.toHaveAttribute("aria-valuenow");
    expect(screen.queryByText("50% complete")).toBeNull();
  });

  it("recovers progress on refresh and opens only after verification", async () => {
    mocks.mutate.mockResolvedValueOnce({ ...mocks.status, state: "running", phase: "Verifying records", processed: 8 })
      .mockResolvedValue({ ...mocks.status, state: "complete" });
    render(<DocsUpgradeGate><div>Application content</div></DocsUpgradeGate>);
    expect(await screen.findByText("80% complete")).toBeVisible();
    expect(screen.queryByText("Application content")).toBeNull();
    expect(await screen.findByText("Application content", {}, { timeout: 3500 })).toBeVisible();
    expect(mocks.mutate).toHaveBeenCalledTimes(2);
  });

  it("lets an administrator retry a failed run", async () => {
    mocks.mutate.mockResolvedValueOnce({ ...mocks.status, state: "failed", message: "Check source rows" })
      .mockResolvedValue({ ...mocks.status, state: "complete" });
    render(<DocsUpgradeGate><div>Application content</div></DocsUpgradeGate>);
    expect(await screen.findByText("Check source rows")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Retry upgrade" }));
    expect(await screen.findByText("Application content")).toBeVisible();
  });

  it("shows a waiting state to non-admin users without an upgrade action", async () => {
    mocks.status = { state: "running", can_run: false, phase: "", processed: 0, total: 0 };
    mocks.mutate.mockResolvedValue(mocks.status);
    render(<DocsUpgradeGate><div>Application content</div></DocsUpgradeGate>);

    expect(await screen.findByText("A provider administrator needs to finish the upgrade. Docs will open automatically when it’s ready.")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Upgrade now" })).not.toBeInTheDocument();
  });
});
