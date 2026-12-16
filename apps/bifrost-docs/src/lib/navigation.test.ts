import { describe, expect, it } from "vitest";
import { reconcileNavigation } from "./navigation";

describe("reconcileNavigation", () => {
  it("keeps saved ordering, moves deleted-section items to unsectioned, and places new assets in the configured default section", () => {
    expect(reconcileNavigation({
      sections: [{ id: "core", name: "Core", items: ["documents"] }, { id: "assets", name: "Custom Assets", items: ["asset:router"] }],
      unsectioned: ["passwords"],
      default_section_id: "assets",
      can_edit: true,
    }, ["passwords", "documents", "asset:router", "asset:switch"])).toEqual({
      sections: [
        { id: "core", name: "Core", items: ["documents"] },
        { id: "assets", name: "Custom Assets", items: ["asset:router", "asset:switch"] },
      ],
      unsectioned: ["passwords"],
      can_edit: true,
      default_section_id: "assets",
    });

    expect(reconcileNavigation({
      sections: [{ id: "core", name: "Core", items: ["documents"] }],
      unsectioned: ["passwords"],
      default_section_id: "assets",
      can_edit: true,
    }, ["passwords", "documents", "asset:router"])).toMatchObject({
      sections: [{ id: "core", name: "Core", items: ["documents"] }],
      unsectioned: ["passwords", "asset:router"],
      default_section_id: "assets",
    });
  });
});
