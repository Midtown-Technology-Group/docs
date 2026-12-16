import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const refs = {
  start: "functions/exports.py::docs_runbook_start",
  list: "functions/exports.py::docs_runbook_list",
  download: "functions/exports.py::docs_runbook_download",
  resume: "functions/exports.py::docs_runbook_resume",
  remove: "functions/exports.py::docs_runbook_delete",
};
const mocks = vi.hoisted(() => ({
  mutate: new Map<string, ReturnType<typeof vi.fn>>(),
  query: vi.fn(),
  organizationId: "",
  mode: { kind: "picker" } as { kind: string; organizationId?: string },
  organizations: [{ id: "org-a", name: "Alpha" }, { id: "org-b", name: "Beta" }, { id: "org-c", name: "Gamma" }],
}));
vi.mock("bifrost", () => ({
  tables: { query: mocks.query },
  useWorkflowMutation: (reference: string) => ({ loading: false, mutate: mocks.mutate.get(reference) ?? vi.fn() }),
}));
vi.mock("@/components/bifrost/BfDialog", () => ({
  BfDialog: ({ open, title, children, footer, headerActions }: { headerActions?: React.ReactNode; open: boolean; title: string; children: React.ReactNode; footer?: React.ReactNode }) => open ? <section role="dialog" aria-label={title}><h2>{title}</h2>{headerActions}{children}{footer}</section> : null,
}));
vi.mock("@/components/layout/useDocsOrganizations", () => ({
  useDocsOrganizations: () => ({ organizationId: mocks.organizationId, mode: mocks.mode, organizations: mocks.organizations, loading: false, error: "", retry: vi.fn() }),
}));

import { RunbookPage } from "./RunbookPage";
import { clearDataCache } from "@/lib/data";

const ready = { id: "rb-1", format: "runbook", organization_ids: ["org-a"], organization_names: ["Alpha"], kinds: ["documents"], status: "completed", counts: { "org-a": { documents: 3, passwords: 2 } }, size_bytes: 4096, created_at: "2026-11-30T10:00:00Z", file_name: "Runbook - Alpha - 2026-11-30.html", downloadable: true };
const failed = { ...ready, id: "rb-2", organization_names: ["Beta"], organization_ids: ["org-b"], status: "failed", error: "The runbook stopped unexpectedly", downloadable: false };

function setup(list: Record<string, unknown> = { runbooks: [ready, failed], is_admin: false }) {
  mocks.mutate.clear();
  mocks.mutate.set(refs.list, vi.fn().mockResolvedValue(list));
  mocks.mutate.set(refs.start, vi.fn().mockResolvedValue({ id: "rb-3", status: "queued" }));
  mocks.mutate.set(refs.download, vi.fn().mockResolvedValue({ url: "https://files.example/runbook.html?sig=1", file_name: "Runbook - Alpha - 2026-11-30.html" }));
  mocks.mutate.set(refs.resume, vi.fn().mockResolvedValue({}));
  mocks.mutate.set(refs.remove, vi.fn().mockResolvedValue({}));
}

beforeEach(() => {
  clearDataCache();
  mocks.organizationId = "";
  mocks.mode = { kind: "picker" };
  mocks.organizations = [{ id: "org-a", name: "Alpha" }, { id: "org-b", name: "Beta" }, { id: "org-c", name: "Gamma" }];
  mocks.query.mockResolvedValue({ documents: [] });
  setup();
});
afterEach(() => { cleanup(); vi.clearAllMocks(); vi.unstubAllGlobals(); });

describe("Runbook page", () => {
  it("starts one runbook job for several organizations and chosen kinds", async () => {
    render(<RunbookPage />);
    await screen.findByRole("table", { name: "Runbooks" });
    fireEvent.click(screen.getByRole("combobox", { name: "Organizations" }));
    fireEvent.click(screen.getByRole("option", { name: "Alpha" }));
    fireEvent.click(screen.getByRole("option", { name: "Gamma" }));
    fireEvent.click(screen.getByText("Domains"));
    fireEvent.click(screen.getByRole("button", { name: "Generate runbook" }));
    await waitFor(() => expect(mocks.mutate.get(refs.start)).toHaveBeenCalledTimes(1));
    const [payload] = mocks.mutate.get(refs.start)!.mock.calls[0];
    expect(payload.organization_ids).toEqual(["org-a", "org-c"]);
    expect(payload.kinds).toContain("documents");
    expect(payload.kinds).not.toContain("domains");
    expect(payload).not.toHaveProperty("folder_ids");
    expect(await screen.findByText(/Generating a runbook for 2 organizations/)).toBeInTheDocument();
    // No in-app preview is rendered.
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
  });

  it("preselects the organization from the route", async () => {
    mocks.organizationId = "org-b";
    render(<RunbookPage />);
    await waitFor(() => expect(screen.getByRole("combobox", { name: "Organizations" })).toHaveTextContent("Beta"));
    fireEvent.click(screen.getByRole("button", { name: "Generate runbook" }));
    await waitFor(() => expect(mocks.mutate.get(refs.start)).toHaveBeenCalledWith(expect.objectContaining({ organization_ids: ["org-b"] })));
  });

  it("lists runbooks with the organization first and downloads through the guarded workflow", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, blob: async () => new Blob(["<html></html>"]) });
    vi.stubGlobal("fetch", fetchMock);
    URL.createObjectURL = vi.fn(() => "blob:runbook");
    URL.revokeObjectURL = vi.fn();
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    render(<RunbookPage />);
    const table = await screen.findByRole("table", { name: "Runbooks" });
    expect(within(table).getAllByRole("columnheader")[0]).toHaveTextContent("Organization");
    expect(within(table).getByText("Ready")).toBeInTheDocument();
    expect(within(table).getAllByText("5")).toHaveLength(2);
    expect(within(table).getByText("The runbook stopped unexpectedly")).toBeInTheDocument();
    fireEvent.click(within(table).getByRole("button", { name: "Download runbook Alpha" }));
    await waitFor(() => expect(mocks.mutate.get(refs.download)).toHaveBeenCalledWith({ export_id: "rb-1" }));
    await waitFor(() => expect(click).toHaveBeenCalled());
    expect(fetchMock).toHaveBeenCalledWith("https://files.example/runbook.html?sig=1");
    const anchor = click.mock.contexts[0] as HTMLAnchorElement;
    expect(anchor.download).toBe("Runbook - Alpha - 2026-11-30.html");
  });

  it("opens a runbook in a new tab and resumes a failed one", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, text: async () => "<html><head></head><body><p>Sample content</p></body></html>" }));
    const tab = { opener: {}, location: { href: "" }, close: vi.fn() };
    const open = vi.spyOn(window, "open").mockImplementation(() => tab as unknown as Window);
    render(<RunbookPage />);
    const table = await screen.findByRole("table", { name: "Runbooks" });
    fireEvent.click(within(table).getByRole("button", { name: "Open runbook Alpha" }));
    const preview = await screen.findByTitle("Runbook preview");
    expect(preview).toHaveAttribute("sandbox", "");
    expect(preview.getAttribute("srcdoc")).toContain("<p>Sample content</p>");
    const details = within(screen.getByRole("dialog", { name: "Runbook details" }));
    expect(details.getByText("Alpha").compareDocumentPosition(preview) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(details.getByText("Organization")).toBeVisible();
    expect(open).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Open in new tab" }));
    await waitFor(() => expect(tab.location.href).toBe("https://files.example/runbook.html?sig=1"));
    expect(open).toHaveBeenCalledWith("", "_blank");
    expect(tab.opener).toBeNull();
    fireEvent.click(within(table).getByRole("button", { name: "Resume" }));
    await waitFor(() => expect(mocks.mutate.get(refs.resume)).toHaveBeenCalledWith({ export_id: "rb-2" }));
  });

  it("confirms before deleting a runbook", async () => {
    render(<RunbookPage />);
    const table = await screen.findByRole("table", { name: "Runbooks" });
    fireEvent.click(within(table).getByRole("button", { name: "Delete runbook Alpha" }));
    const dialog = screen.getByRole("dialog", { name: "Delete this runbook?" });
    expect(mocks.mutate.get(refs.remove)).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete runbook" }));
    await waitFor(() => expect(mocks.mutate.get(refs.remove)).toHaveBeenCalledWith({ export_id: "rb-1" }));
  });

  it("keeps a customer to their own organization and shows the server's refusal", async () => {
    mocks.mode = { kind: "fixed", organizationId: "org-a" };
    mocks.organizations = [{ id: "org-a", name: "Alpha" }];
    setup({ runbooks: [], is_admin: false });
    mocks.mutate.set(refs.start, vi.fn().mockRejectedValue(new Error("You can generate runbooks only for organizations you can see")));
    render(<RunbookPage />);
    const picker = screen.getByRole("combobox", { name: "Organizations" });
    await waitFor(() => expect(picker).toHaveTextContent("Alpha"));
    expect(picker).toHaveAttribute("aria-disabled", "true");
    expect(await screen.findByText("No runbooks yet")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Generate runbook" }));
    expect(await screen.findByText("You can generate runbooks only for organizations you can see")).toBeInTheDocument();
  });

  it("sends organization-scoped folder filters when chosen", async () => {
    mocks.organizationId = "org-a";
    mocks.query.mockImplementation(async (table: string) => ({ documents: table === "docs-document-folders" ? [{ id: "f-1", data: { name: "Network" } }] : [] }));
    render(<RunbookPage />);
    await waitFor(() => expect(mocks.query).toHaveBeenCalledWith("docs-document-folders", expect.objectContaining({ where: expect.objectContaining({ organization_id: "org-a" }) })));
    fireEvent.click(screen.getByRole("combobox", { name: "Document folders" }));
    fireEvent.click(await screen.findByRole("option", { name: "Network" }));
    fireEvent.click(screen.getByRole("button", { name: "Generate runbook" }));
    await waitFor(() => expect(mocks.mutate.get(refs.start)).toHaveBeenCalledWith(expect.objectContaining({ organization_ids: ["org-a"], folder_ids: ["org-a:f-1"] })));
  });
});
