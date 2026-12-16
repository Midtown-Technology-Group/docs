import { describe, expect, it } from "vitest";
import { assetTypeValuesFromTemplate, bundledAssetTypeTemplates, exportAssetTypeTemplate, parseAssetTypeTemplate } from "./AssetTypeTemplates";

describe("asset type template exchange", () => {
  it("provides fictional firewall and switch starter definitions that open as independent editable copies", () => {
    const firewall = bundledAssetTypeTemplates.find((template) => template.name === "Firewall");
    const networkSwitch = bundledAssetTypeTemplates.find((template) => template.name === "Network switch");

    expect(firewall).toBeDefined();
    expect(networkSwitch).toBeDefined();
    const copy = assetTypeValuesFromTemplate(firewall!);
    copy.fields[0].name = "Changed locally";
    expect(firewall!.fields[0].name).not.toBe("Changed locally");
  });

  it("exports only portable field properties and accepts the same definition on import", () => {
    const portable = exportAssetTypeTemplate({
      name: "Firewall",
      icon: "Shield",
      active: false,
      fields: [{
        key: "deployment_mode", name: "Deployment mode", type: "select", required: true,
        show_in_list: true, default_value: "Standalone", options: ["Standalone", "High availability"],
        source: { private: "do not export" },
      }],
    });

    expect(portable).toEqual({
      schema_version: 1,
      name: "Firewall",
      icon: "Shield",
      fields: [{
        key: "deployment_mode", name: "Deployment mode", type: "select", required: true,
        show_in_list: true, default_value: "Standalone", options: ["Standalone", "High availability"],
      }],
    });
    expect(parseAssetTypeTemplate(JSON.stringify(portable))).toEqual({ definition: portable, errors: [] });
  });

  it("rejects malformed portable definitions before they can open in the editor", () => {
    const result = parseAssetTypeTemplate(JSON.stringify({
      schema_version: 1, name: "Broken", fields: [{
        key: "interface", name: "Interface", type: "select", required: false,
        show_in_list: false, default_value: "Missing", options: ["", "Up", "Up"], extra: true,
      }], extra: true,
    }));

    expect(result.definition).toBeUndefined();
    expect(result.errors).toEqual(expect.arrayContaining([
      expect.stringMatching(/unknown property/i),
      expect.stringMatching(/empty/i),
      expect.stringMatching(/duplicate/i),
      expect.stringMatching(/default/i),
    ]));
  });
});
