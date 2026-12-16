import { describe, expect, it } from "vitest";
import { stableId } from "./stable-id";

describe("stableId", () => {
  it("matches the migration's Python uuid5 identity", async () => {
    await expect(stableId("00000000-0000-0000-0000-000000000002", "configurations", "39515717")).resolves.toBe("d3c87fcb-9a4a-5640-93fc-13cbe0fff9cd");
  });
});
