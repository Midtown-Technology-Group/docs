import { describe, expect, it, vi } from "vitest";
import { folderPaths, loadRunbookChoices } from "./runbook";
import type { TableQuery } from "./table-query";

describe("runbook choices", () => {
  it("builds nested folder paths", () => {
    const paths = folderPaths([
      { id: "f-1", data: { name: "Procedures" } },
      { id: "f-2", data: { name: "Network", parent_id: "f-1" } },
    ]);
    expect(paths.get("f-2")).toBe("Procedures / Network");
  });

  it("offers organization-scoped folder keys and the shared asset types for each organization", async () => {
    const query = vi.fn(async (table: string, options: { where?: { organization_id?: string } }) => ({
      documents: table === "docs-document-folders"
        ? [{ id: `folder-${options.where?.organization_id}`, data: { name: "Ops" } }]
        : [{ id: "type-shared", data: { name: "Backup" } }],
    })) as unknown as TableQuery;
    const choices = await loadRunbookChoices(query, [{ id: "org-a", name: "Alpha" }, { id: "org-b", name: "Beta" }]);
    expect(choices.folders.map((folder) => folder.key)).toEqual(["org-a:folder-org-a", "org-a:", "org-b:folder-org-b", "org-b:"]);
    expect(choices.folders.map((folder) => folder.label)).toEqual(["Alpha · Ops", "Alpha · Unfiled documents", "Beta · Ops", "Beta · Unfiled documents"]);
    expect(choices.assetTypes.map((type) => type.key)).toEqual(["org-a:type-shared", "org-b:type-shared"]);
    // The shared library is read once, without an organization filter.
    const typeCalls = (query as unknown as { mock: { calls: Array<[string, { where?: unknown }]> } }).mock.calls.filter(([table]) => table === "docs-flexible-asset-types");
    expect(typeCalls).toHaveLength(1);
    expect(typeCalls[0][1].where).toBeUndefined();
  });
});
