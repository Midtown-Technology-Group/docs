import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ mutate: new Map<string, ReturnType<typeof vi.fn>>() }));
vi.mock("bifrost", () => ({
  tables: {},
  useWorkflowMutation: (reference: string) => ({ loading: false, mutate: mocks.mutate.get(reference) ?? vi.fn() }),
}));
vi.mock("@/components/bifrost/BfDialog", () => ({
  BfDialog: ({ title, children, footer }: { title: string; children: React.ReactNode; footer?: React.ReactNode }) => <section role="dialog" aria-label={title}>{children}{footer}</section>,
}));

import { REVISION_WORKFLOWS, RevisionHistory } from "./RevisionHistory";

const revision = { id: "rev-1", created_at: "2026-12-01T10:00:00Z", actor_name: "Pat", action: "edit", changed: ["Hostname"], values: { name: "Firewall", hostname: "fw-01" } };

beforeEach(() => {
  mocks.mutate.clear();
  mocks.mutate.set(REVISION_WORKFLOWS.list, vi.fn().mockResolvedValue({ revisions: [revision] }));
  mocks.mutate.set(REVISION_WORKFLOWS.restore, vi.fn().mockResolvedValue({}));
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe("Revision history", () => {
  it("lists earlier versions and restores one after confirming", async () => {
    const onRestored = vi.fn();
    render(<RevisionHistory kind="configurations" recordId="cfg-1" name="Firewall" canRestore onClose={vi.fn()} onRestored={onRestored} />);
    expect(await screen.findByText("Hostname")).toBeInTheDocument();
    expect(screen.getByText(/Before an edit by Pat/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Restore version from/ }));
    expect(mocks.mutate.get(REVISION_WORKFLOWS.restore)).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Restore this version" }));
    await waitFor(() => expect(mocks.mutate.get(REVISION_WORKFLOWS.restore)).toHaveBeenCalledWith({ revision_id: "rev-1" }));
    expect(onRestored).toHaveBeenCalled();
  });

  it("hides restore for readers", async () => {
    render(<RevisionHistory kind="configurations" recordId="cfg-1" name="Firewall" canRestore={false} onClose={vi.fn()} onRestored={vi.fn()} />);
    await screen.findByText("Hostname");
    expect(screen.queryByRole("button", { name: /Restore/ })).not.toBeInTheDocument();
  });
});
