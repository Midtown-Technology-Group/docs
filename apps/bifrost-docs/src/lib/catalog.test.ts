import { describe, expect, it } from "vitest";
import { CONFIGURATION_ASSET_TYPE_ID, catalogEnabledWhere, catalogEntry, catalogSearchWhere, legacyConfigurationPath, relatedRecordPath } from "./catalog";

describe("catalog browse contracts", () => {
  it("uses a server-side contains filter against the resource's safe search field", () => {
    expect(catalogSearchWhere(catalogEntry("flexible-assets"), "edge-01")).toEqual({
      name: { contains: "edge-01" },
    });
  });

  it("does not produce a search filter for blank terms", () => {
    expect(catalogSearchWhere(catalogEntry("documents"), "   ")).toBeUndefined();
  });

  it("routes known related records within the app and leaves unknown records external", () => {
    expect(relatedRecordPath("configurations", "config-123")).toBe("/configurations/config-123");
    expect(relatedRecordPath("unknown", "legacy-123")).toBeNull();
  });

  it("redirects every legacy configuration path to the Configuration asset type", () => {
    expect(legacyConfigurationPath("/configurations")).toBe(`/browse?type=flexible-assets&assetType=${CONFIGURATION_ASSET_TYPE_ID}`);
    expect(legacyConfigurationPath("/configurations/config-123")).toBe("/flexible-assets/config-123");
    expect(legacyConfigurationPath("/org/northwind/configurations")).toBe(`/org/northwind/assets/${CONFIGURATION_ASSET_TYPE_ID}`);
    expect(legacyConfigurationPath("/org/northwind/configurations/config-123")).toBe(`/org/northwind/assets/${CONFIGURATION_ASSET_TYPE_ID}/config-123`);
    expect(legacyConfigurationPath("/documents/doc-123")).toBeNull();
  });

  it("hides archived documents and disabled records unless the caller asks to see them", () => {
    expect(catalogEnabledWhere("documents")).toEqual({ archived: { ne: true } });
    expect(catalogEnabledWhere("documents", true)).toEqual({});
    expect(catalogEnabledWhere("flexible-assets")).toEqual({ is_enabled: { ne: false } });
    expect(catalogEnabledWhere("flexible-assets", true)).toEqual({});
    expect(catalogEnabledWhere("passwords")).toEqual({ archived: { ne: true } });
    expect(catalogEnabledWhere("passwords", true)).toEqual({});
    expect(catalogEnabledWhere("locations")).toEqual({ is_enabled: { ne: false } });
  });
});

describe("unified documentation assets", () => {
  it("uses Configuration as an ordinary flexible asset type without an asset-kind filter", () => {
    expect(CONFIGURATION_ASSET_TYPE_ID).toBe("07c81ea7-d387-5ea2-a7e8-11e74fe59ad9");
    expect(catalogEntry("flexible-assets").table).toBe("docs-assets");
  });
});
