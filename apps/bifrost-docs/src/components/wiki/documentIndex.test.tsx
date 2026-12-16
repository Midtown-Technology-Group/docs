import { clearDataCache } from "@/lib/data";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DOCUMENT_INDEX_READ, withIndexReads } from "@/test-index";
import { folderTrail, normalizeIndex, useDocumentIndex, type IndexedFolder } from "./documentIndex";

const mocks = vi.hoisted(() => ({
  mutate: vi.fn(),
  query: vi.fn(),
  invalidate: () => {},
  accessLost: () => {},
  realtime: vi.fn(),
}));

vi.mock("bifrost", async () => ({
  tables: { query: (await import("@/test-index")).withIndexReads((...args) => mocks.query(...args), organizationId => mocks.mutate("test:document-index", { organization_id: organizationId })) },
  useWorkflowMutation: (reference: string) => ({ mutate: (values: unknown) => mocks.mutate(reference, values) }),
}));
vi.mock("@/lib/table-realtime", () => ({
  useTableInvalidations: (ids: string[], scope: string | null, invalidate: () => void, accessLost: () => void) => {
    mocks.realtime(ids, scope);
    // The real hook drops cached reads before calling back on a live change or access loss.
    mocks.invalidate = () => { clearDataCache(); invalidate(); };
    mocks.accessLost = () => { clearDataCache(); accessLost(); };
  },
}));

afterEach(() => { cleanup(); mocks.mutate.mockReset(); mocks.query.mockReset(); mocks.realtime.mockReset(); });

describe("normalizeIndex", () => {
  it("maps the workflow payload to camel-cased folders and documents", () => {
    expect(normalizeIndex({
      organization_id: "org-1",
      folders: [{ id: "f1", name: "Runbooks", parent_id: "", source_system: "itglue", restricted: true }],
      documents: [{ id: "d1", name: "Wi-Fi", folder_id: "f1", source_system: "bifrost", status: "draft", restricted: false, updated_at: "2026-11-01T00:00:00Z" }],
    })).toEqual({
      folders: [{ id: "f1", name: "Runbooks", parentId: "", sourceSystem: "itglue", restricted: true }],
      documents: [{ id: "d1", name: "Wi-Fi", folderId: "f1", sourceSystem: "bifrost", status: "draft", restricted: false, updatedAt: "2026-11-01T00:00:00Z" }],
    });
  });

  it("drops rows without ids, tolerates malformed fields, and supplies readable fallbacks", () => {
    const index = normalizeIndex({
      folders: [null, "folder", { name: "No id" }, { id: "f2", name: 7, parent_id: null, restricted: "yes" }],
      documents: [{ id: "" }, { id: "d2", name: "", folder_id: 12, status: "", updated_at: 5 }],
    });
    expect(index.folders).toEqual([{ id: "f2", name: "f2", parentId: "", sourceSystem: undefined, restricted: false }]);
    expect(index.documents).toEqual([{ id: "d2", name: "Untitled document", folderId: "", sourceSystem: undefined, status: undefined, restricted: false, updatedAt: undefined }]);
  });

  it.each([undefined, null, "oops", 42, { folders: "nope", documents: {} }])("returns an empty index for %j", response => {
    expect(normalizeIndex(response)).toEqual({ folders: [], documents: [] });
  });
});

describe("folderTrail", () => {
  const folders: IndexedFolder[] = [
    { id: "root", name: "Root", parentId: "", restricted: false },
    { id: "child", name: "Child", parentId: "root", restricted: false },
    { id: "leaf", name: "Leaf", parentId: "child", restricted: false },
    { id: "orphan", name: "Orphan", parentId: "missing", restricted: false },
    { id: "a", name: "A", parentId: "b", restricted: false },
    { id: "b", name: "B", parentId: "a", restricted: false },
  ];

  it("returns the chain from the root to the folder", () => {
    expect(folderTrail(folders, "leaf").map(folder => folder.id)).toEqual(["root", "child", "leaf"]);
  });

  it("stops at missing parents and unknown or empty folder ids", () => {
    expect(folderTrail(folders, "orphan").map(folder => folder.id)).toEqual(["orphan"]);
    expect(folderTrail(folders, "missing")).toEqual([]);
    expect(folderTrail(folders, null)).toEqual([]);
    expect(folderTrail(folders, "")).toEqual([]);
  });

  it("terminates on cycles without repeating folders", () => {
    expect(folderTrail(folders, "a").map(folder => folder.id)).toEqual(["b", "a"]);
  });
});

describe("useDocumentIndex", () => {
  function respond(body: unknown = { folders: [{ id: "f1", name: "Runbooks", parent_id: "" }], documents: [{ id: "d1", name: "Wi-Fi", folder_id: "f1" }] }) {
    mocks.query.mockImplementation(async (table: string) => ({ table_id: `${table}-id`, documents: [] }));
    mocks.mutate.mockImplementation(async () => body);
  }

  it("loads once per organization from both tables and subscribes to them", async () => {
    respond();
    const { result } = renderHook(() => useDocumentIndex("org-1", "viewer-1"));
    expect(result.current.loading).toBe(true);
    await waitFor(() => expect(result.current.loaded).toBe(true));

    expect(mocks.mutate).toHaveBeenCalledTimes(1);
    expect(mocks.mutate).toHaveBeenCalledWith(DOCUMENT_INDEX_READ, { organization_id: "org-1" });
    expect(result.current.folders.map(folder => folder.name)).toEqual(["Runbooks"]);
    expect(result.current.documents.map(document => document.folderId)).toEqual(["f1"]);
    await waitFor(() => expect(mocks.realtime).toHaveBeenLastCalledWith(["docs-document-folders-id", "docs-documents-id"], "org-1"));
  });

  it("drops archived and other-organization rows the table returned and keeps the source update time", async () => {
    respond({ folders: [], documents: [
      { id: "d1", name: "Wi-Fi", updated_at: "2026-11-01T00:00:00Z" },
      { id: "d2", name: "Old", archived: true },
      { id: "d3", name: "Elsewhere", organization_id: "org-2" },
    ] });
    const { result } = renderHook(() => useDocumentIndex("org-1", "viewer-1"));
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(result.current.documents).toEqual([expect.objectContaining({ id: "d1", updatedAt: "2026-11-01T00:00:00Z" })]);
    expect(mocks.query).toHaveBeenCalledWith("docs-documents", expect.objectContaining({ where: { organization_id: "org-1", archived: { ne: true } } }));
  });

  it("stays idle without an organization", () => {
    respond();
    const { result } = renderHook(() => useDocumentIndex("", "viewer-1"));
    expect(result.current).toMatchObject({ loading: false, loaded: false, folders: [], documents: [] });
    expect(mocks.mutate).not.toHaveBeenCalled();
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it("keeps loaded rows during a realtime refresh and replaces them when it completes", async () => {
    respond();
    const { result } = renderHook(() => useDocumentIndex("org-1", "viewer-1"));
    await waitFor(() => expect(result.current.loaded).toBe(true));
    let finish!: (value: unknown) => void;
    mocks.mutate.mockImplementation(() => new Promise(resolve => { finish = resolve; }));

    act(() => mocks.invalidate());
    expect(result.current.loading).toBe(true);
    expect(result.current.documents.map(document => document.name)).toEqual(["Wi-Fi"]);
    await act(async () => finish({ folders: [], documents: [{ id: "d2", name: "Firewall", folder_id: "" }] }));
    expect(result.current.documents.map(document => document.name)).toEqual(["Firewall"]);
    expect(result.current.loading).toBe(false);
  });

  it("shows this tab's last index at once on remount while a fresh copy loads", async () => {
    respond();
    const first = renderHook(() => useDocumentIndex("org-1", "viewer-1"));
    await waitFor(() => expect(first.result.current.loaded).toBe(true));
    first.unmount();
    clearDataCache();
    mocks.mutate.mockImplementation(() => new Promise(() => {}));
    const { result } = renderHook(() => useDocumentIndex("org-1", "viewer-1"));
    expect(result.current.loaded).toBe(true);
    expect(result.current.loading).toBe(true);
    expect(result.current.documents.map(document => document.name)).toEqual(["Wi-Fi"]);
    const other = renderHook(() => useDocumentIndex("org-1", "viewer-2"));
    expect(other.result.current.documents).toEqual([]);
  });

  it("surfaces a failure and recovers through reload", async () => {
    mocks.query.mockResolvedValue({ table_id: "id", documents: [] });
    mocks.mutate.mockRejectedValueOnce(new Error("Index unavailable")).mockResolvedValue({ folders: [], documents: [{ id: "d1", name: "Wi-Fi" }] });
    const { result } = renderHook(() => useDocumentIndex("org-1", "viewer-1"));
    await waitFor(() => expect(result.current.error).toBe("Index unavailable"));
    expect(result.current.loaded).toBe(false);

    await act(async () => result.current.reload());
    expect(result.current.error).toBe("");
    expect(result.current.documents).toHaveLength(1);
  });

  it("never shows a previous viewer's or organization's rows for a new scope", async () => {
    respond();
    const { result, rerender } = renderHook(({ organizationId, viewerId }) => useDocumentIndex(organizationId, viewerId), { initialProps: { organizationId: "org-1", viewerId: "viewer-1" } });
    await waitFor(() => expect(result.current.loaded).toBe(true));
    mocks.mutate.mockImplementation(() => new Promise(() => {}));

    rerender({ organizationId: "org-1", viewerId: "viewer-2" });
    expect(result.current).toMatchObject({ loaded: false, loading: true, folders: [], documents: [] });
    rerender({ organizationId: "org-2", viewerId: "viewer-2" });
    expect(result.current).toMatchObject({ organizationId: "org-2", loaded: false, folders: [], documents: [] });
  });

  it("clears rows when realtime access is lost", async () => {
    respond();
    const { result } = renderHook(() => useDocumentIndex("org-1", "viewer-1"));
    await waitFor(() => expect(result.current.loaded).toBe(true));

    act(() => mocks.accessLost());
    expect(result.current).toMatchObject({ loaded: false, loading: false, folders: [], documents: [] });
    expect(mocks.realtime).toHaveBeenLastCalledWith([], "org-1");
  });
});
