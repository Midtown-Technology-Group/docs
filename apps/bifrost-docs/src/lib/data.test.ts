import { describe, expect, it, vi } from "vitest";

const sdk = vi.hoisted(() => ({
  query: vi.fn(),
  get: vi.fn(),
  update: vi.fn(),
  subscribe: vi.fn(),
}));
vi.mock("bifrost", () => ({ tables: sdk, useWorkflowMutation: () => ({ mutate: vi.fn(), loading: false }) }));

import { clearDataCache, invalidateTable, tables } from "./data";

describe("shared table reads", () => {
  it("merges identical in-flight reads and forwards arguments unchanged", async () => {
    let finish!: (value: unknown) => void;
    sdk.query.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    const first = tables.query("docs-documents", { where: { organization_id: "o" }, limit: 1 });
    const second = tables.query("docs-documents", { where: { organization_id: "o" }, limit: 1 });
    finish({ table_id: "documents-uuid", documents: [] });
    await expect(first).resolves.toEqual(await second);
    expect(sdk.query).toHaveBeenCalledTimes(1);
    expect(sdk.query).toHaveBeenCalledWith("docs-documents", { where: { organization_id: "o" }, limit: 1 });
  });

  it("reads again after a write to the same table or a live change by table id", async () => {
    clearDataCache(); sdk.query.mockReset();
    sdk.query.mockResolvedValue({ table_id: "folders-uuid", documents: [] });
    sdk.update.mockResolvedValue({ id: "f1" });
    await tables.query("docs-document-folders", { limit: 5 });
    await tables.query("docs-document-folders", { limit: 5 });
    expect(sdk.query).toHaveBeenCalledTimes(1);
    await tables.update("docs-document-folders", "f1", { name: "Renamed" });
    await tables.query("docs-document-folders", { limit: 5 });
    expect(sdk.query).toHaveBeenCalledTimes(2);
    invalidateTable("folders-uuid"); // realtime events carry the table UUID
    await tables.query("docs-document-folders", { limit: 5 });
    expect(sdk.query).toHaveBeenCalledTimes(3);
  });

  it("does not keep failed reads", async () => {
    clearDataCache(); sdk.get.mockReset();
    sdk.get.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({ id: "d1" });
    await expect(tables.get("docs-documents", "d1")).rejects.toThrow("offline");
    await expect(tables.get("docs-documents", "d1")).resolves.toEqual({ id: "d1" });
  });
});
