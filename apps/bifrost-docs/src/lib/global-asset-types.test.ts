import { describe, expect, it, vi } from "vitest";
import { groupGlobalAssetTypes, loadGlobalAssetTypeGroups, resolveGlobalAssetTypeIds } from "./global-asset-types";

const importedA = { id: "destination-a", data: { name: "Endpoints", source_system: "itglue", source_id: "source-type-7", organization_id: "org-a" } };
const importedB = { id: "destination-b", data: { name: "Endpoints", source_system: "itglue", source_id: "source-type-7", organization_id: "org-b" } };

 describe("global asset type groups", () => {
  it("combines imported copies by their exact IT Glue source identity while native same-name types remain distinct", () => {
    const groups = groupGlobalAssetTypes([
      importedA,
      importedB,
      { id: "native-a", data: { name: "Endpoints", source_system: "bifrost", source_id: "native-a" } },
      { id: "native-b", data: { name: "Endpoints", source_system: "bifrost", source_id: "native-b" } },
    ]);

    expect(groups).toEqual([
      expect.objectContaining({ id: "destination-a", name: "Endpoints", typeIds: ["destination-a", "destination-b"] }),
      expect.objectContaining({ id: "native-a", name: "Endpoints", typeIds: ["native-a"] }),
      expect.objectContaining({ id: "native-b", name: "Endpoints", typeIds: ["native-b"] }),
    ]);
  });

  it("resolves a global route to every visible imported copy but preserves a scoped route's one type ID", () => {
    const groups = groupGlobalAssetTypes([importedA, importedB]);

    expect(resolveGlobalAssetTypeIds(groups, "destination-b", "")).toEqual(["destination-a", "destination-b"]);
    expect(resolveGlobalAssetTypeIds(groups, "destination-b", "org-b")).toEqual(["destination-b"]);
  });

  it("loads every type page before grouping", async () => {
    const query = vi.fn()
      .mockResolvedValueOnce({ documents: [importedA], table_id: "types-uuid" })
      .mockResolvedValueOnce({ documents: [importedB], table_id: "types-uuid" })
      .mockResolvedValueOnce({ documents: [], table_id: "types-uuid" });

    const groups = await loadGlobalAssetTypeGroups(query, "", { pageSize: 1 });

    expect(groups).toHaveLength(1);
    expect(groups?.[0]?.typeIds).toEqual(["destination-a", "destination-b"]);
    expect(query).toHaveBeenNthCalledWith(3, "docs-flexible-asset-types", expect.objectContaining({ offset: 2, limit: 1 }));
  });
  it("reads the one shared type library in every scope", async () => {
    const query = vi.fn().mockResolvedValue({ documents: [importedB], table_id: "types-uuid" });
    await loadGlobalAssetTypeGroups(query, "org-b");
    expect(query.mock.calls[0][1]).not.toHaveProperty("where");
  });

});

describe("shared custom asset count rule", () => {
  it("counts enabled records per type group, scoped to the organization when one is selected", async () => {
    const { assetTypeCountQuery, loadAssetTypeCounts } = await import("./global-asset-types");
    const groups = [{ id: "apps", typeIds: ["apps"] }, { id: "azure", typeIds: ["azure-a", "azure-b"] }];
    expect(assetTypeCountQuery(groups, "org-a")).toEqual({
      targets: [
        { key: "apps", table: "docs-assets", where: { flexible_asset_type_id: { in: ["apps"] } } },
        { key: "azure", table: "docs-assets", where: { flexible_asset_type_id: { in: ["azure-a", "azure-b"] } } },
      ],
      sharedWhere: { is_enabled: { ne: false }, organization_id: "org-a" },
    });
    expect(assetTypeCountQuery(groups, "").sharedWhere).toEqual({ is_enabled: { ne: false } });
    // 39 records exist, 10 of them disabled: every surface reports 29.
    const query = async (_table: string, options: Record<string, unknown>) => ({ total: (options.where as { is_enabled?: unknown }).is_enabled ? 29 : 39, table_id: "assets" });
    const snapshot = await loadAssetTypeCounts(query, groups.slice(0, 1), "org-a");
    expect(snapshot.counts).toEqual({ apps: 29 });
  });
});
