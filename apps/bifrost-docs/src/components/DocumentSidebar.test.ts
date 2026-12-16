import { trackRecentRecord } from "./layout/recentRecords";
import { clearDataCache } from "@/lib/data";
import "@testing-library/jest-dom/vitest";
import { createElement, Fragment } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, useLocation, useNavigate } from "react-router-dom";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { buildFolderTree, canMoveFolder, DocumentSidebar } from "./DocumentSidebar";
import { DocumentIndexProvider, useDocumentIndex } from "./wiki/documentIndex";
import { folderExpansionStorageKey } from "./useDocumentNavigationState";
import { DOCUMENT_INDEX_READ as DOCUMENT_INDEX_WORKFLOW } from "@/test-index";

type IndexBody = { folders: Array<Record<string, unknown>>; documents: Array<Record<string, unknown>> };

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  insert: vi.fn(),
  update: vi.fn(),
  mutate: vi.fn(),
  invalidate: () => {},
  accessLost: () => {},
  organization: { organizationId: "org-acme", selected: { id: "org-acme", name: "Acme" } as { id: string; name: string } | null, viewerId: "viewer-1" as string | null },
}));

vi.mock("bifrost", async () => ({
  tables: { query: (await import("@/test-index")).withIndexReads((...args) => mocks.query(...args), organizationId => mocks.mutate("test:document-index", { organization_id: organizationId })), insert: mocks.insert, update: mocks.update },
  useWorkflowMutation: (reference: string) => ({
    mutate: (values: unknown) => mocks.mutate(reference, values),
  }),
}));

vi.mock("@/components/layout/useDocsOrganizations", () => ({
  useDocsOrganizations: () => mocks.organization,
}));

vi.mock("@/lib/table-realtime", () => ({
  useTableInvalidations: (_ids: string[], _scope: string | null, invalidate: () => void, accessLost: () => void) => {
    // The real hook drops cached reads before calling back on a live change or access loss.
    mocks.invalidate = () => { clearDataCache(); invalidate(); };
    mocks.accessLost = () => { clearDataCache(); accessLost(); };
  },
}));

beforeAll(() => {
  // jsdom does not implement modal dialogs; BfDialog only needs open/close to toggle the attribute.
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) { this.removeAttribute("open"); };
});

const folders = [
  { id: "folder-runbooks", name: "Runbooks", parent_id: "", source_system: "bifrost", restricted: false },
  { id: "folder-network", name: "Network", parent_id: "folder-runbooks", source_system: "bifrost", restricted: false },
  { id: "folder-operations", name: "Operations", parent_id: "", source_system: "bifrost", restricted: false },
];
const documents = [
  { id: "document-network", name: "Network runbook", folder_id: "folder-runbooks", source_system: "bifrost", status: "draft", restricted: false },
  { id: "document-wifi", name: "Wi-Fi setup", folder_id: "folder-network", source_system: "bifrost", status: "draft", restricted: false },
  { id: "document-audit", name: "Audit checklist", folder_id: "", source_system: "bifrost", status: "draft", restricted: false },
];
const tree: IndexBody = { folders, documents };

/** Exact folder-button match; the screen reader document count is part of the accessible name. */
const folderName = (name: string) => new RegExp(`^${name}( Restricted)?( \\d+ documents)?$`);
const folderButton = (name: string) => screen.getByRole("button", { name: folderName(name) });
const findFolderButton = (name: string) => screen.findByRole("button", { name: folderName(name) });
const indexCalls = () => mocks.mutate.mock.calls.filter(([reference]) => reference === DOCUMENT_INDEX_WORKFLOW);

function mockIndex(body: IndexBody | ((organizationId: string) => IndexBody | Promise<IndexBody>) = tree) {
  mocks.query.mockImplementation((table: string) => Promise.resolve({ table_id: `${table}-id`, documents: [] }));
  mocks.mutate.mockImplementation((reference: string, values: { organization_id?: string }) => {
    if (reference !== DOCUMENT_INDEX_WORKFLOW) return Promise.resolve({ ok: true });
    const result = typeof body === "function" ? body(values.organization_id ?? "") : body;
    return Promise.resolve(result).then(value => ({ organization_id: values.organization_id, ...value }));
  });
}

function IndexedSidebar({ selectedFolderId = null, onSelect = vi.fn(), canWrite = true, isAdmin = false }: { selectedFolderId?: string | null; onSelect?: (id: string | null) => void; canWrite?: boolean; isAdmin?: boolean }) {
  const index = useDocumentIndex(mocks.organization.organizationId, mocks.organization.viewerId);
  return createElement(DocumentIndexProvider, { value: index, children: createElement(DocumentSidebar, { selectedFolderId, onSelect, canWrite, isAdmin }) });
}

function sidebarTree(props: Parameters<typeof IndexedSidebar>[0] = {}) {
  return createElement(Fragment, null, createElement(IndexedSidebar, props), createElement(LocationProbe));
}

function renderSidebar(props: Parameters<typeof IndexedSidebar>[0] = {}, path = "/org/org-acme/documents") {
  return render(createElement(MemoryRouter, { initialEntries: [path] }, sidebarTree(props)));
}

function LocationProbe() {
  const location = useLocation();
  const navigate = useNavigate();
  return createElement(Fragment, null,
    createElement("output", { "data-testid": "location" }, `${location.pathname}${location.search}`),
    createElement("button", { onClick: () => navigate("/org/org-acme/documents/document-wifi") }, "Open nested document directly"),
  );
}

async function chooseDestination(dialogName: string, folder: string) {
  const dialog = await screen.findByRole("dialog", { name: dialogName });
  fireEvent.click(within(dialog).getByRole("combobox", { name: "Destination folder" }));
  fireEvent.click(within(dialog).getByRole("option", { name: new RegExp(`^${folder}`) }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Move" }));
  return dialog;
}

/** Folders start collapsed; most scenarios below exercise a tree the person has already opened. */
function rememberExpanded(organizationId: string, ids: string[], viewerId = "viewer-1") {
  localStorage.setItem(folderExpansionStorageKey(organizationId, viewerId), JSON.stringify(ids));
}

beforeEach(() => {
  rememberExpanded("org-acme", ["folder-runbooks", "folder-network", "folder-operations", "folder-archive"]);
  rememberExpanded("org-new", ["folder-new"]);
});

afterEach(() => {
  localStorage.clear();
  cleanup();
  mocks.query.mockReset();
  mocks.insert.mockReset();
  mocks.update.mockReset();
  mocks.mutate.mockReset();
  mocks.organization = { organizationId: "org-acme", selected: { id: "org-acme", name: "Acme" }, viewerId: "viewer-1" };
});

describe("document folder tree helpers", () => {
  it("keeps cyclic and orphaned folders reachable without creating recursive children", () => {
    const roots = buildFolderTree([
      { id: "a", name: "Alpha", parentId: "b" },
      { id: "b", name: "Beta", parentId: "a" },
      { id: "orphan", name: "Orphan", parentId: "missing" },
      { id: "root", name: "Root", parentId: "" },
      { id: "child", name: "Child", parentId: "root" },
    ]);

    expect(roots.map((node) => node.id)).toEqual(["a", "b", "orphan", "root"]);
    expect(roots.find((node) => node.id === "root")?.children.map((node) => node.id)).toEqual(["child"]);
  });

  it("does not allow a folder to move into itself or one of its descendants", () => {
    const rows = [
      { id: "parent", name: "Parent", parentId: "" },
      { id: "child", name: "Child", parentId: "parent" },
      { id: "other", name: "Other", parentId: "" },
    ];

    expect(canMoveFolder(rows, "parent", "parent")).toBe(false);
    expect(canMoveFolder(rows, "parent", "child")).toBe(false);
    expect(canMoveFolder(rows, "parent", "other")).toBe(true);
  });
});

describe("DocumentSidebar document navigation", () => {
  it("lets readers pin pages locally and isolates favorites by account and organization", async () => {
    mockIndex();
    const view = renderSidebar({ canWrite: false });
    fireEvent.click(await screen.findByRole("button", { name: "Favorite Wi-Fi setup" }));
    const favorites = () => screen.queryByRole("region", { name: "Favorites" });
    expect(within(favorites()!).getByText("Wi-Fi setup")).toBeVisible();
    expect(mocks.update).not.toHaveBeenCalled();
    view.unmount();
    mocks.organization.viewerId = "someone-else";
    const other = renderSidebar();
    await screen.findByText("Audit checklist");
    expect(favorites()).toBeNull();
    other.unmount();
    mocks.organization.viewerId = "viewer-1";
    mocks.organization.organizationId = "org-new";
    const next = renderSidebar();
    await screen.findByText("Audit checklist");
    expect(favorites()).toBeNull();
    next.unmount();
    mocks.organization.organizationId = "org-acme";
    renderSidebar();
    fireEvent.click(await screen.findByRole("button", { name: "Remove Wi-Fi setup from favorites" }));
    expect(favorites()).toBeNull();
  });

  it("resolves recent IDs from the current tree, excluding unavailable, foreign and pinned pages", async () => {
    mockIndex();
    renderSidebar();
    await screen.findByText("Network runbook");
    act(() => {
      for (const [id, organizationId] of [["document-network", "org-acme"], ["document-audit", "org-new"], ["lost", "org-acme"]]) {
        trackRecentRecord("viewer-1", { id, kind: "documents", organizationId, name: "Old private name" });
      }
    });
    const summary = screen.getByText("Recently viewed");
    fireEvent.click(summary);
    const recent = within(summary.closest("details")!);
    expect(recent.getByText("Network runbook")).toBeVisible();
    expect(recent.queryByText("Audit checklist")).toBeNull();
    expect(screen.queryByText("Old private name")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Actions for Network runbook" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Add to favorites" }));
    expect(screen.queryByText("Recently viewed")).toBeNull();
    fireEvent.change(screen.getByLabelText("Filter documents"), { target: { value: "audit" } });
    expect(screen.queryByText("Favorites")).toBeNull();
  });

  it("offers shared folder icons to administrators and saves to the current tenant", async () => {
    mockIndex();
    const editor = renderSidebar();
    fireEvent.click(await screen.findByRole("button", { name: "Actions for Runbooks" }));
    expect(screen.queryByRole("menuitem", { name: "Change folder icon" })).toBeNull();
    editor.unmount();
    renderSidebar({ isAdmin: true });
    fireEvent.click(await screen.findByRole("button", { name: "Actions for Runbooks" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Change folder icon" }));
    fireEvent.click(within(screen.getByRole("group", { name: "Folder icon" })).getByRole("button", { name: "Security" }));
    await waitFor(() => expect(mocks.update).toHaveBeenCalledWith("docs-document-folders", "folder-runbooks", { icon: "Security" }, "org-acme"));
    await waitFor(() => expect(screen.queryByRole("group", { name: "Folder icon" })).toBeNull());
  });

  it("loads the tree from the document tables and filters by document title", async () => {
    mockIndex();
    renderSidebar();

    expect(await screen.findByRole("button", { name: "Network runbook" })).toBeInTheDocument();
    expect(indexCalls()).toEqual([[DOCUMENT_INDEX_WORKFLOW, { organization_id: "org-acme" }]]);
    // One load reads each table once, a full page at a time.
    expect(mocks.query).toHaveBeenCalledWith("docs-documents", expect.objectContaining({ where: { organization_id: "org-acme", archived: { ne: true } }, limit: 1000, skip_count: true }));
    expect(mocks.query.mock.calls.filter(([table]) => table === "docs-documents")).toHaveLength(1);

    fireEvent.change(screen.getByLabelText("Filter documents"), { target: { value: "audit" } });

    expect(screen.getByRole("button", { name: "Audit checklist" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Network runbook" })).not.toBeInTheDocument();
    expect(screen.getByText("Audit", { selector: "mark" })).toBeInTheDocument();
  });

  it("lists folders before unfiled documents and summarizes totals", async () => {
    mockIndex();
    renderSidebar();
    await screen.findByRole("button", { name: "Audit checklist" });

    const root = screen.getByLabelText("Document tree").querySelector(".wiki-tree__root") as HTMLElement;
    const labels = Array.from(root.children).map(item => item.querySelector(".wiki-tree__label")?.textContent);
    expect(labels).toEqual(["Operations", "Runbooks", "Audit checklist"]);
    expect(folderButton("Runbooks")).toHaveAccessibleName("Runbooks 2 documents");
    expect(screen.getByRole("button", { name: /^All documents/ })).toHaveTextContent("All documents3");
    expect(screen.getByText("3 folders · 3 documents")).toBeInTheDocument();
    expect(screen.getAllByText("Draft")).toHaveLength(3);
  });

  it("marks restricted folders and documents with an accessible lock", async () => {
    mockIndex({
      folders: [{ ...folders[0], restricted: true }],
      documents: [{ ...documents[0], restricted: true, status: "published" }],
    });
    renderSidebar();

    const document = await screen.findByRole("button", { name: "Network runbook" });
    expect(within(document).getByLabelText("Restricted")).toBeInTheDocument();
    expect(within(folderButton("Runbooks")).getByLabelText("Restricted")).toBeInTheDocument();
    expect(screen.queryByText("Draft")).not.toBeInTheDocument();
  });

  it("does not load the index until an organization is selected", async () => {
    mocks.organization = { organizationId: "", selected: null, viewerId: "viewer-1" };
    mockIndex();
    renderSidebar();

    expect(await screen.findByText("Choose an organization to browse its documents.")).toBeInTheDocument();
    expect(mocks.mutate).not.toHaveBeenCalled();
    expect(mocks.query).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Filter documents")).toBeDisabled();
  });

  it("ignores an old organization response after the selected organization changes", async () => {
    let resolveOld: (value: IndexBody) => void = () => {};
    mocks.organization = { organizationId: "org-old", selected: { id: "org-old", name: "Old" }, viewerId: "viewer-1" };
    mockIndex(organizationId => organizationId === "org-old"
      ? new Promise<IndexBody>(resolve => { resolveOld = resolve; })
      : { folders: [{ id: "folder-new", name: "New folder", parent_id: "" }], documents: [{ id: "document-new", name: "New document", folder_id: "folder-new" }] });
    const view = renderSidebar({}, "/org/org-old/documents");
    await waitFor(() => expect(indexCalls()).toHaveLength(1));

    mocks.organization = { organizationId: "org-new", selected: { id: "org-new", name: "New" }, viewerId: "viewer-1" };
    view.rerender(createElement(MemoryRouter, { initialEntries: ["/org/org-new/documents"] }, sidebarTree()));
    expect(await screen.findByRole("button", { name: "New document" })).toBeInTheDocument();

    await act(async () => resolveOld({ folders: [{ id: "old-folder", name: "Old folder", parent_id: "" }], documents: [{ id: "old-document", name: "Old document", folder_id: "" }] }));
    expect(screen.queryByRole("button", { name: "Old document" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: folderName("Old folder") })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "New document" })).toBeInTheDocument();
    expect(indexCalls().map(([, values]) => values)).toEqual([{ organization_id: "org-old" }, { organization_id: "org-new" }]);
  });

  it("surfaces an index failure with a retry that reloads the index", async () => {
    mocks.query.mockResolvedValue({ table_id: "table-id", documents: [] });
    mocks.mutate.mockRejectedValueOnce(new Error("Index unavailable")).mockResolvedValue({ organization_id: "org-acme", ...tree });
    renderSidebar();

    expect(await screen.findByText("Index unavailable")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Network runbook" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    expect(await screen.findByRole("button", { name: "Network runbook" })).toBeInTheDocument();
    expect(screen.queryByText("Index unavailable")).not.toBeInTheDocument();
    expect(indexCalls()).toHaveLength(2);
  });

  it("keeps documents in nested folders instead of flattening them into their parent", async () => {
    mockIndex();
    renderSidebar();

    const wifi = await screen.findByRole("button", { name: "Wi-Fi setup" });
    const networkFolder = folderButton("Network").closest("li") as HTMLElement;
    expect(networkFolder).toContainElement(wifi);
    expect(folderButton("Runbooks").closest("li")).toContainElement(networkFolder);
  });

  it("reveals matching documents through collapsed ancestors and restores the previous collapse after filtering", async () => {
    mockIndex();
    renderSidebar();
    fireEvent.click(await screen.findByRole("button", { name: "Collapse Runbooks" }));

    fireEvent.change(screen.getByLabelText("Filter documents"), { target: { value: "wi-fi" } });
    expect(screen.getByRole("button", { name: "Wi-Fi setup" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Network runbook" })).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Filter documents"), { target: { value: "" } });
    expect(screen.getByRole("button", { name: "Expand Runbooks" })).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("button", { name: "Wi-Fi setup" })).not.toBeInTheDocument();
  });

  it("filters unrelated nested branches while keeping a matching folder's entire subtree available", async () => {
    mockIndex({ folders: [...folders, { id: "folder-archive", name: "Archive", parent_id: "folder-runbooks" }], documents });
    renderSidebar();
    await findFolderButton("Archive");

    fireEvent.change(screen.getByLabelText("Filter documents"), { target: { value: "wi-fi" } });
    expect(folderButton("Network")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: folderName("Archive") })).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Filter documents"), { target: { value: "runbooks" } });
    expect(screen.getByRole("button", { name: "Network runbook" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Wi-Fi setup" })).toBeInTheDocument();
    expect(folderButton("Archive")).toBeInTheDocument();
  });

  it("preserves a child's collapsed state when its parent closes and reopens", async () => {
    mockIndex();
    renderSidebar();
    fireEvent.click(await screen.findByRole("button", { name: "Collapse Network" }));
    fireEvent.click(screen.getByRole("button", { name: "Collapse Runbooks" }));
    fireEvent.click(screen.getByRole("button", { name: "Expand Runbooks" }));

    expect(screen.getByRole("button", { name: "Expand Network" })).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("button", { name: "Wi-Fi setup" })).not.toBeInTheDocument();
  });

  it("collapses and expands every folder from the footer", async () => {
    mockIndex();
    renderSidebar();
    await screen.findByRole("button", { name: "Wi-Fi setup" });

    fireEvent.click(screen.getByRole("button", { name: "Collapse all" }));
    expect(screen.queryByRole("button", { name: "Network runbook" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Audit checklist" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Expand all" }));
    expect(screen.getByRole("button", { name: "Wi-Fi setup" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Collapse all" })).toBeInTheDocument();
  });

  it("reveals the active document's ancestors after navigation outside the tree", async () => {
    mockIndex();
    renderSidebar();
    fireEvent.click(await screen.findByRole("button", { name: "Collapse Network" }));
    fireEvent.click(screen.getByRole("button", { name: "Collapse Runbooks" }));
    fireEvent.click(screen.getByRole("button", { name: "Open nested document directly" }));

    expect(await screen.findByRole("button", { name: "Wi-Fi setup" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("button", { name: "Collapse Runbooks" })).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("button", { name: "Collapse Network" })).toHaveAttribute("aria-expanded", "true");
    // Manual collapse still works while that document remains active.
    fireEvent.click(screen.getByRole("button", { name: "Collapse Runbooks" }));
    expect(screen.queryByRole("button", { name: "Wi-Fi setup" })).not.toBeInTheDocument();
  });

  it("scrolls the selected document inside the tree without scrolling the page", async () => {
    mockIndex();
    const rectangle = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const top = this.getAttribute("aria-current") === "page" ? 300 : 0;
      const height = this.classList.contains("document-sidebar__tree") ? 100 : 32;
      return { x: 0, y: top, top, bottom: top + height, left: 0, right: 240, width: 240, height, toJSON: () => ({}) };
    });
    const pageScroll = vi.spyOn(window, "scrollTo");
    try {
      renderSidebar();
      await screen.findByRole("button", { name: "Wi-Fi setup" });
      fireEvent.click(screen.getByRole("button", { name: "Open nested document directly" }));

      await waitFor(() => expect(screen.getByLabelText("Document tree").scrollTop).toBeGreaterThan(0));
      expect(pageScroll).not.toHaveBeenCalled();
    } finally { rectangle.mockRestore(); pageScroll.mockRestore(); }
  });

  it("shows an explicit empty result when no folder or document matches the filter", async () => {
    mockIndex();
    renderSidebar();
    await findFolderButton("Runbooks");
    fireEvent.change(screen.getByLabelText("Filter documents"), { target: { value: "no matching title" } });

    const treeRegion = within(screen.getByLabelText("Document tree"));
    expect(treeRegion.getByRole("status")).toHaveTextContent("No titles match “no matching title”.");
    expect(screen.queryByRole("button", { name: "Collapse all" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Clear filter" }));
    expect(treeRegion.queryByRole("status")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Wi-Fi setup" })).toBeInTheDocument();
  });

  it("starts every folder collapsed for a person who has not opened any", async () => {
    localStorage.clear();
    mockIndex();
    renderSidebar();

    expect(await screen.findByRole("button", { name: "Expand Runbooks" })).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("button", { name: "Network runbook" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Audit checklist" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Expand all" })).toBeInTheDocument();
  });

  it("remembers each person's expand and collapse choices per organization across visits", async () => {
    localStorage.clear();
    mockIndex();
    const first = renderSidebar();
    fireEvent.click(await screen.findByRole("button", { name: "Expand Runbooks" }));
    expect(screen.getByRole("button", { name: "Network runbook" })).toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem(folderExpansionStorageKey("org-acme", "viewer-1")) ?? "[]")).toEqual(["folder-runbooks"]);
    first.unmount();

    renderSidebar();
    expect(await screen.findByRole("button", { name: "Collapse Runbooks" })).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("button", { name: "Expand Network" })).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(screen.getByRole("button", { name: "Collapse Runbooks" }));
    expect(JSON.parse(localStorage.getItem(folderExpansionStorageKey("org-acme", "viewer-1")) ?? "null")).toEqual([]);
    cleanup();

    // Another person in the same organization keeps their own (default collapsed) tree.
    rememberExpanded("org-acme", ["folder-runbooks"]);
    mocks.organization = { ...mocks.organization, viewerId: "viewer-2" };
    renderSidebar();
    expect(await screen.findByRole("button", { name: "Expand Runbooks" })).toHaveAttribute("aria-expanded", "false");
  });

  it("falls back to collapsed folders when browser storage is unavailable", async () => {
    localStorage.clear();
    const getItem = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
    const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("blocked"); });
    try {
      mockIndex();
      renderSidebar();
      fireEvent.click(await screen.findByRole("button", { name: "Expand Runbooks" }));
      expect(screen.getByRole("button", { name: "Network runbook" })).toBeInTheDocument();
    } finally { getItem.mockRestore(); setItem.mockRestore(); }
  });

  it("shows an empty organization message when the index has no folders or documents", async () => {
    mockIndex({ folders: [], documents: [] });
    renderSidebar();

    expect(await screen.findByText("No documents yet for Acme.")).toBeInTheDocument();
  });

  it("opens an organization-scoped document route from the sidebar", async () => {
    mockIndex();
    renderSidebar();

    const link = await screen.findByRole("button", { name: "Network runbook" });
    expect(link).toHaveAttribute("href", "/org/org-acme/documents/document-network");
    fireEvent.click(link);

    expect(screen.getByTestId("location")).toHaveTextContent("/org/org-acme/documents/document-network");
  });

  it("selects folders and the all-documents row through onSelect", async () => {
    mockIndex();
    const onSelect = vi.fn();
    renderSidebar({ onSelect, selectedFolderId: "folder-network" });

    expect(await findFolderButton("Network")).toHaveAttribute("aria-current", "true");
    expect(screen.getByRole("button", { name: /^All documents/ })).not.toHaveAttribute("aria-current");
    fireEvent.click(folderButton("Operations"));
    expect(onSelect).toHaveBeenCalledWith("folder-operations");
    fireEvent.click(screen.getByRole("button", { name: /^All documents/ }));
    expect(onSelect).toHaveBeenLastCalledWith(null);
  });

  it("starts a new document in the selected folder from the header and folder menu", async () => {
    mockIndex();
    renderSidebar({ selectedFolderId: "folder-network" });
    await findFolderButton("Runbooks");

    expect(screen.getByRole("link", { name: "New document" })).toHaveAttribute("href", "/org/org-acme/documents/new?folder=folder-network");
    fireEvent.click(screen.getByRole("button", { name: "Actions for Runbooks" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "New document here" }));

    expect(screen.getByTestId("location")).toHaveTextContent("/org/org-acme/documents/new?folder=folder-runbooks");
  });

  it("hides write controls from readers", async () => {
    mockIndex();
    renderSidebar({ canWrite: false });
    await screen.findByRole("button", { name: "Network runbook" });

    expect(screen.queryByRole("link", { name: "New document" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "New folder" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Actions for/ })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Network runbook" })).toHaveAttribute("draggable", "false");
  });

  it("moves a document through the destination dialog without loading its body separately", async () => {
    mockIndex();
    renderSidebar();

    await screen.findByRole("button", { name: "Network runbook" });
    fireEvent.click(screen.getByRole("button", { name: "Actions for Network runbook" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Move to folder…" }));
    const dialog = await chooseDestination("Move document", "Operations");
    expect(dialog).toHaveTextContent("Choose where “Network runbook” should live.");

    await waitFor(() => expect(mocks.mutate).toHaveBeenCalledWith(
      "functions/authoring.py::docs_update_draft",
      { document_id: "document-network", folder_id: "folder-operations" },
    ));
    await waitFor(() => expect(indexCalls()).toHaveLength(2));
    expect(screen.queryByRole("dialog", { name: "Move document" })).not.toBeInTheDocument();
    // Only the tree's own table reads; the document body is never loaded separately.
    expect(mocks.query.mock.calls.every(([, params]) => params.skip_count === true && params.limit === 1000)).toBe(true);
  });

  it("moves a published document through the document update workflow and to the top level", async () => {
    mockIndex({ folders, documents: documents.map(document => document.id === "document-network" ? { ...document, status: "published" } : document) });
    renderSidebar();

    await screen.findByRole("button", { name: "Network runbook" });
    fireEvent.click(screen.getByRole("button", { name: "Actions for Network runbook" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Move to folder…" }));
    await chooseDestination("Move document", "Top level");

    await waitFor(() => expect(mocks.mutate).toHaveBeenCalledWith(
      expect.stringContaining("docs_update_document"),
      { document_id: "document-network", folder_id: null },
    ));
  });

  it("keeps a failed move dialog open with the error", async () => {
    mockIndex();
    const base = mocks.mutate.getMockImplementation()!;
    mocks.mutate.mockImplementation((reference: string, values: unknown) => reference === "functions/authoring.py::docs_update_draft" ? Promise.reject(new Error("Folder is restricted")) : base(reference, values));
    renderSidebar();

    await screen.findByRole("button", { name: "Network runbook" });
    fireEvent.click(screen.getByRole("button", { name: "Actions for Network runbook" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Move to folder…" }));
    const dialog = await chooseDestination("Move document", "Operations");

    expect(await within(dialog).findByText("Folder is restricted")).toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "Move document" })).toBeInTheDocument();
  });

  it("keeps imported-item provenance quiet until the item is moved", async () => {
    mockIndex({ folders, documents: documents.map((document) => document.id === "document-network" ? { ...document, source_system: "itglue", status: "published" } : document) });
    renderSidebar();

    await screen.findByRole("button", { name: "Network runbook" });
    expect(screen.queryByText(/Imported documents keep IT Glue as their source/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Actions for Network runbook" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Move to folder…" }));
    await chooseDestination("Move document", "Operations");

    expect(await screen.findByText("Imported documents keep IT Glue as their source; a later source change can move it back.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByText(/Imported documents keep IT Glue/)).not.toBeInTheDocument();
  });

  it("puts folder actions in an accessible compact menu", async () => {
    mockIndex();
    renderSidebar();

    await findFolderButton("Runbooks");
    expect(screen.queryByRole("button", { name: "Rename Runbooks" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Move Runbooks" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Actions for Runbooks" }));
    expect((await screen.findAllByRole("menuitem")).map(item => item.textContent)).toEqual(["New document here", "Rename folder", "Move folder…"]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Rename folder" }));

    expect(screen.getByLabelText("Rename Runbooks")).toBeInTheDocument();
  });

  it("renames a folder and refreshes the index", async () => {
    mockIndex();
    mocks.update.mockResolvedValue({});
    renderSidebar();

    await findFolderButton("Runbooks");
    fireEvent.click(screen.getByRole("button", { name: "Actions for Runbooks" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Rename folder" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Rename Runbooks" }), { target: { value: "Playbooks" } });
    fireEvent.click(screen.getByRole("button", { name: "Save folder name" }));

    await waitFor(() => expect(mocks.update).toHaveBeenCalledWith("docs-document-folders", "folder-runbooks", { name: "Playbooks" }, "org-acme"));
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "Rename Runbooks" })).not.toBeInTheDocument());
    expect(indexCalls()).toHaveLength(2);
  });

  it("moves a folder through the destination dialog and never offers its own subtree", async () => {
    mockIndex();
    renderSidebar();

    await findFolderButton("Runbooks");
    fireEvent.click(screen.getByRole("button", { name: "Actions for Runbooks" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Move folder…" }));
    const dialog = await screen.findByRole("dialog", { name: "Move folder" });
    fireEvent.click(within(dialog).getByRole("combobox", { name: "Destination folder" }));
    const options = within(dialog).getAllByRole("option").map(option => option.textContent ?? "");
    expect(options.some(option => option.startsWith("Operations"))).toBe(true);
    expect(options.some(option => option.startsWith("Network"))).toBe(false);
    expect(options.some(option => option.startsWith("Runbooks"))).toBe(false);
    fireEvent.click(within(dialog).getByRole("option", { name: /^Operations/ }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Move" }));

    await waitFor(() => expect(mocks.mutate).toHaveBeenCalledWith(
      "functions/folders.py::docs_move_document_folder",
      { folder_id: "folder-runbooks", parent_id: "folder-operations" },
    ));
  });

  it("preserves an unsaved folder rename through pending and completed background refresh", async () => {
    mockIndex();
    renderSidebar();
    await findFolderButton("Runbooks");
    fireEvent.click(screen.getByRole("button", { name: "Actions for Runbooks" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Rename folder" }));
    const editor = screen.getByRole("textbox", { name: "Rename Runbooks" });
    fireEvent.change(editor, { target: { value: "Unsaved folder name" } });
    const pending: Array<() => void> = [];
    mocks.mutate.mockImplementation(() => new Promise(resolve => pending.push(() => resolve({ organization_id: "org-acme", ...tree }))));

    act(() => mocks.invalidate());
    await waitFor(() => expect(pending).toHaveLength(1));
    // A background refresh keeps the loaded tree interactive rather than flashing the skeleton.
    expect(screen.getByLabelText("Document tree")).toHaveAttribute("aria-busy", "false");
    expect(screen.getByRole("textbox", { name: "Rename Runbooks" })).toBe(editor);
    expect(editor).toHaveValue("Unsaved folder name");
    expect(screen.getByRole("button", { name: "Wi-Fi setup" })).toBeInTheDocument();
    await act(async () => { pending.forEach(resolve => resolve()); });
    expect(screen.getByRole("textbox", { name: "Rename Runbooks" })).toBe(editor);
    expect(editor).toHaveValue("Unsaved folder name");
    fireEvent.click(screen.getByRole("button", { name: "Cancel rename" }));
    expect(screen.queryByRole("textbox", { name: "Rename Runbooks" })).not.toBeInTheDocument();
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.mutate.mock.calls.every(([reference]) => reference === DOCUMENT_INDEX_WORKFLOW)).toBe(true);
  });

  it("refreshes the tree when a realtime invalidation arrives", async () => {
    mockIndex();
    renderSidebar();
    await screen.findByRole("button", { name: "Network runbook" });
    mockIndex({ folders, documents: [...documents, { id: "document-new", name: "Firewall rules", folder_id: "folder-operations" }] });

    act(() => mocks.invalidate());

    expect(await screen.findByRole("button", { name: "Firewall rules" })).toBeInTheDocument();
    expect(indexCalls()).toHaveLength(2);
  });

  // Regression: losing access must invalidate an in-flight index request so a late response
  // cannot repopulate the tree with rows the caller can no longer see.
  it("clears loaded folder names and editors on access loss, including a late refresh response", async () => {
    mockIndex();
    renderSidebar();
    await findFolderButton("Runbooks");
    fireEvent.click(screen.getByRole("button", { name: "Actions for Runbooks" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Rename folder" }));
    const pending: Array<() => void> = [];
    mocks.mutate.mockImplementation(() => new Promise(resolve => pending.push(() => resolve({ organization_id: "org-acme", ...tree }))));
    act(() => mocks.invalidate());
    await waitFor(() => expect(pending).toHaveLength(1));
    act(() => mocks.accessLost());
    expect(screen.queryByRole("textbox", { name: "Rename Runbooks" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: folderName("Runbooks") })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Wi-Fi setup" })).not.toBeInTheDocument();
    await act(async () => { pending.forEach(resolve => resolve()); });
    expect(screen.queryByRole("button", { name: folderName("Runbooks") })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Wi-Fi setup" })).not.toBeInTheDocument();
  });

  it("keeps folder creation in the compact top toolbar and creates inside the selected folder", async () => {
    mockIndex();
    mocks.insert.mockResolvedValue({});
    renderSidebar({ selectedFolderId: "folder-runbooks" });
    await findFolderButton("Runbooks");
    const create = screen.getByRole("button", { name: "New folder" });
    expect(create.closest(".wiki-tree__header")).not.toBeNull();
    expect(create.textContent).toBe("");
    fireEvent.click(create);
    const name = screen.getByRole("textbox", { name: "New folder" });
    expect(name.closest(".wiki-tree__header")).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    expect(await screen.findByText("Folder name is required.")).toBeInTheDocument();
    fireEvent.change(name, { target: { value: "Vendors" } });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));

    await waitFor(() => expect(mocks.insert).toHaveBeenCalledWith("docs-document-folders", expect.objectContaining({ organization_id: "org-acme", name: "Vendors", parent_id: "folder-runbooks", source_system: "bifrost" })));
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "New folder" })).not.toBeInTheDocument());
    expect(indexCalls()).toHaveLength(2);
  });

  it("keeps the document tree in its own scroll region", async () => {
    mockIndex();
    renderSidebar();

    await screen.findByRole("button", { name: "Network runbook" });
    expect(screen.getByLabelText("Document tree")).toContainElement(screen.getByRole("button", { name: "Network runbook" }));
  });

  it("moves a dragged folder through the existing scoped folder workflow", async () => {
    mockIndex();
    renderSidebar();

    const source = await findFolderButton("Runbooks");
    const destination = folderButton("Operations");
    const transfer = {
      types: ["application/x-bifrost-docs-sidebar"],
      effectAllowed: "",
      setData: vi.fn(),
      getData: vi.fn(() => JSON.stringify({ kind: "folder", id: "folder-runbooks" })),
    };
    fireEvent.dragStart(source, { dataTransfer: transfer });
    fireEvent.dragOver(destination, { dataTransfer: transfer });
    expect(destination.parentElement).toHaveAttribute("data-drop-active", "true");
    fireEvent.drop(destination, { dataTransfer: transfer });

    await waitFor(() => expect(mocks.mutate).toHaveBeenCalledWith(
      "functions/folders.py::docs_move_document_folder",
      { folder_id: "folder-runbooks", parent_id: "folder-operations" },
    ));
  });
});
