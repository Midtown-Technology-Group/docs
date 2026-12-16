import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const refs = {
  start: "functions/exports.py::docs_export_start",
  list: "functions/exports.py::docs_export_list",
  download: "functions/exports.py::docs_export_download",
  resume: "functions/exports.py::docs_export_resume",
  remove: "functions/exports.py::docs_export_delete",
};
const mocks = vi.hoisted(() => ({
  mutate: new Map<string, ReturnType<typeof vi.fn>>(),
  mode: { kind: "picker" } as { kind: string; organizationId?: string },
  organizations: [{ id: "org-a", name: "Alpha" }, { id: "org-b", name: "Beta" }, { id: "org-c", name: "Gamma" }],
}));
vi.mock("bifrost", () => ({
  tables: {},
  useWorkflowMutation: (reference: string) => ({ loading: false, mutate: mocks.mutate.get(reference) ?? vi.fn() }),
}));
vi.mock("@/components/bifrost/BfDialog", () => ({
  BfDialog: ({ open, title, children, footer }: { open: boolean; title: string; children: React.ReactNode; footer?: React.ReactNode }) => open ? <section role="dialog" aria-label={title}><h2>{title}</h2>{children}{footer}</section> : null,
}));
vi.mock("@/components/layout/useDocsOrganizations", () => ({
  useDocsOrganizations: () => ({ organizationId: "", mode: mocks.mode, organizations: mocks.organizations, loading: false, error: "", retry: vi.fn() }),
}));

import { EXPORT_WARNING, ExportsPage } from "./ExportsPage";

const completed = { id: "exp-1", organization_ids: ["org-a", "org-b"], organization_names: ["Alpha", "Beta"], kinds: ["documents"], include_passwords: false, status: "completed", counts: { "org-a": { documents: 3 }, "org-b": { documents: 2 } }, files_included: 1, size_bytes: 2048, created_at: "2026-11-30T10:00:00Z", file_name: "bifrost-docs-export.zip", downloadable: true };

function setup(list: Record<string, unknown> = { exports: [completed], can_include_passwords: false }) {
  mocks.mutate.clear();
  mocks.mutate.set(refs.list, vi.fn().mockResolvedValue(list));
  mocks.mutate.set(refs.start, vi.fn().mockResolvedValue({ id: "exp-2", status: "queued" }));
  mocks.mutate.set(refs.download, vi.fn().mockResolvedValue({ url: "https://files.example/export.zip?sig=1", file_name: "bifrost-docs-export.zip" }));
  mocks.mutate.set(refs.resume, vi.fn().mockResolvedValue({}));
  mocks.mutate.set(refs.remove, vi.fn().mockResolvedValue({}));
}

beforeEach(() => { mocks.mode = { kind: "picker" }; mocks.organizations = [{ id: "org-a", name: "Alpha" }, { id: "org-b", name: "Beta" }, { id: "org-c", name: "Gamma" }]; setup(); });
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe("Exports page", () => {
  it("starts one export for several selected organizations with secrets excluded", async () => {
    render(<ExportsPage />);
    await screen.findByText("Alpha, Beta");
    fireEvent.click(screen.getByRole("combobox", { name: "Organizations" }));
    fireEvent.click(screen.getByRole("option", { name: "Alpha" }));
    fireEvent.click(screen.getByRole("option", { name: "Gamma" }));
    fireEvent.click(screen.getByText("Attachments and images"));
    expect(screen.queryByRole("switch", { name: "Include password values" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Start export" }));
    const dialog = screen.getByRole("dialog", { name: "Start this export?" });
    expect(mocks.mutate.get(refs.start)).not.toHaveBeenCalled();
    expect(within(dialog).getByTestId("export-warning")).toHaveTextContent(EXPORT_WARNING);
    expect(within(dialog).queryByText(/includes password values/)).not.toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Start export" }));
    await waitFor(() => expect(mocks.mutate.get(refs.start)).toHaveBeenCalledTimes(1));
    const [payload] = mocks.mutate.get(refs.start)!.mock.calls[0];
    expect(payload.organization_ids).toEqual(["org-a", "org-c"]);
    expect(payload.kinds).toContain("documents");
    expect(payload.kinds).not.toContain("attachments");
    expect(payload.include_passwords).toBe(false);
    expect(await screen.findByText(/Export started for 2 organizations/)).toBeInTheDocument();
  });

  it("lists past exports and downloads through the guarded workflow", async () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    render(<ExportsPage />);
    const table = await screen.findByRole("table", { name: "Exports" });
    expect(within(table).getByText("Ready")).toBeInTheDocument();
    expect(within(table).getByText("5 records · 1 files")).toBeInTheDocument();
    fireEvent.click(within(table).getByRole("button", { name: "Download export exp-1" }));
    await waitFor(() => expect(mocks.mutate.get(refs.download)).toHaveBeenCalledWith({ export_id: "exp-1" }));
    expect(click).toHaveBeenCalled();
  });

  it("includes password values after the same warning plus a password notice", async () => {
    setup({ exports: [], can_include_passwords: true });
    render(<ExportsPage />);
    const toggle = await screen.findByRole("switch", { name: "Include password values" });
    fireEvent.click(screen.getByRole("combobox", { name: "Organizations" }));
    fireEvent.click(screen.getByRole("option", { name: "Beta" }));
    fireEvent.click(toggle);
    fireEvent.click(screen.getByRole("button", { name: "Start export" }));
    const dialog = screen.getByRole("dialog", { name: "Start this export?" });
    expect(within(dialog).getByTestId("export-warning")).toHaveTextContent(EXPORT_WARNING);
    expect(within(dialog).getByText(/includes password values, notes and one-time password seeds unencrypted/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Start export" }));
    await waitFor(() => expect(mocks.mutate.get(refs.start)).toHaveBeenCalledWith(expect.objectContaining({ organization_ids: ["org-b"], include_passwords: true })));
  });

  it("shows the server's refusal when a caller exports an organization outside their scope", async () => {
    mocks.mode = { kind: "fixed", organizationId: "org-a" };
    mocks.organizations = [{ id: "org-a", name: "Alpha" }];
    setup({ exports: [], can_include_passwords: false });
    mocks.mutate.set(refs.start, vi.fn().mockRejectedValue(new Error("You can export only your own organization")));
    render(<ExportsPage />);
    const picker = screen.getByRole("combobox", { name: "Organizations" });
    await waitFor(() => expect(picker).toHaveTextContent("Alpha"));
    expect(picker).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(screen.getByRole("button", { name: "Start export" }));
    fireEvent.click(within(screen.getByRole("dialog", { name: "Start this export?" })).getByRole("button", { name: "Start export" }));
    expect(await screen.findByText("You can export only your own organization")).toBeInTheDocument();
  });

  it("confirms before deleting an export", async () => {
    render(<ExportsPage />);
    const table = await screen.findByRole("table", { name: "Exports" });
    fireEvent.click(within(table).getByRole("button", { name: "Delete export exp-1" }));
    const dialog = screen.getByRole("dialog", { name: "Delete this export?" });
    expect(mocks.mutate.get(refs.remove)).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete export" }));
    await waitFor(() => expect(mocks.mutate.get(refs.remove)).toHaveBeenCalledWith({ export_id: "exp-1" }));
  });
});
