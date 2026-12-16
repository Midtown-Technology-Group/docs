import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it } from "vitest";
import { DocumentIndexProvider, type DocumentIndex, type IndexedDocument, type IndexedFolder } from "./documentIndex";
import { FolderOverview } from "./FolderOverview";

afterEach(cleanup);

const folders: IndexedFolder[] = [
  { id: "runbooks", name: "Runbooks", parentId: "", restricted: false },
  { id: "network", name: "Network", parentId: "runbooks", restricted: true },
  { id: "wifi", name: "Wi-Fi", parentId: "network", restricted: false },
  { id: "vendors", name: "Vendors", parentId: "", restricted: false },
  { id: "orphan", name: "Archive 10", parentId: "missing", restricted: false },
  { id: "archive2", name: "Archive 2", parentId: "", restricted: false },
];
const documents: IndexedDocument[] = [
  { id: "d1", name: "Runbook", folderId: "runbooks", restricted: false },
  { id: "d2", name: "Switches", folderId: "network", restricted: false },
  { id: "d3", name: "SSIDs", folderId: "wifi", restricted: false },
  { id: "d4", name: "Unfiled", folderId: "", restricted: false },
];

function index(overrides: Partial<DocumentIndex> = {}): DocumentIndex {
  return { organizationId: "org-1", folders, documents, loading: false, error: "", loaded: true, reload: async () => {}, ...overrides };
}

function renderOverview(props: { folderId: string | null; total?: number; actions?: React.ReactNode }, value: DocumentIndex | null = index()) {
  const overview = <FolderOverview organizationId="org-1" {...props} />;
  return render(<MemoryRouter>{value ? <DocumentIndexProvider value={value}>{overview}</DocumentIndexProvider> : overview}</MemoryRouter>);
}

describe("FolderOverview", () => {
  it("summarizes the whole organization at the root and lists top-level folders in natural order", () => {
    renderOverview({ folderId: null, actions: <button type="button">New document</button> });

    expect(screen.getByRole("heading", { level: 1, name: "All documents" })).toBeInTheDocument();
    expect(screen.getByText("4 documents across 6 folders")).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Breadcrumb" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "New document" })).toBeInTheDocument();
    const cards = within(screen.getByRole("list", { name: "Folders" })).getAllByRole("listitem");
    // Orphaned folders surface at the root rather than disappearing.
    expect(cards.map(card => card.querySelector(".folder-card__name")?.textContent)).toEqual(["Archive 2", "Archive 10", "Runbooks", "Vendors"]);
    expect(cards[2]).toHaveAttribute("href", "/org/org-1/documents?folder=runbooks");
    // Totals include every nested document.
    expect(cards[2]).toHaveTextContent("3 docs · 1 folder");
    expect(cards[3]).toHaveTextContent("0 docs");
  });

  it("shows a folder's subfolders, its document total, breadcrumbs to its parent, and restriction", () => {
    renderOverview({ folderId: "runbooks", total: 1 });

    expect(screen.getByRole("heading", { level: 1, name: "Runbooks" })).toBeInTheDocument();
    expect(screen.getByText("1 folder · 1 document in this folder")).toBeInTheDocument();
    const subfolders = within(screen.getByRole("list", { name: "Subfolders" })).getAllByRole("listitem");
    expect(subfolders).toHaveLength(1);
    expect(subfolders[0]).toHaveTextContent("Network");
    expect(subfolders[0]).toHaveTextContent("2 docs · 1 folder");
    expect(within(subfolders[0]).getByLabelText("Restricted")).toBeInTheDocument();
    expect(within(screen.getByRole("navigation", { name: "Breadcrumb" })).getAllByRole("link").map(link => link.textContent)).toEqual(["Documents"]);
  });

  it("links the breadcrumbs through the parent chain of a nested folder", () => {
    renderOverview({ folderId: "wifi", total: 1 });

    expect(screen.getByRole("heading", { level: 1, name: "Wi-Fi" })).toBeInTheDocument();
    const crumbs = within(screen.getByRole("navigation", { name: "Breadcrumb" })).getAllByRole("link");
    expect(crumbs.map(link => [link.textContent, link.getAttribute("href")])).toEqual([
      ["Documents", "/org/org-1/documents"],
      ["Runbooks", "/org/org-1/documents?folder=runbooks"],
      ["Network", "/org/org-1/documents?folder=network"],
    ]);
    expect(screen.queryByRole("list", { name: "Subfolders" })).not.toBeInTheDocument();
    expect(screen.getByText("1 document in this folder")).toBeInTheDocument();
  });

  it("shows a loading placeholder for a folder name until the index loads, then reports an unavailable folder", () => {
    const view = renderOverview({ folderId: "secret" }, index({ folders: [], documents: [], loaded: false, loading: true }));
    expect(screen.getByLabelText("Loading folder")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Folder unavailable" })).not.toBeInTheDocument();

    view.rerender(<MemoryRouter><DocumentIndexProvider value={index({ folders: [], documents: [] })}><FolderOverview organizationId="org-1" folderId="secret" /></DocumentIndexProvider></MemoryRouter>);
    expect(screen.getByRole("heading", { level: 1, name: "Folder unavailable" })).toBeInTheDocument();
  });

  it("reports loading at the root before the index arrives, even without a provider", () => {
    renderOverview({ folderId: null }, null);
    expect(screen.getByRole("heading", { level: 1, name: "All documents" })).toBeInTheDocument();
    expect(screen.getByText("Loading documents…")).toBeInTheDocument();
    expect(screen.queryByRole("list")).not.toBeInTheDocument();
  });
});
