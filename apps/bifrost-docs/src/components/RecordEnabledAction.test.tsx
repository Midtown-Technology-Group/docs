// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RecordEnabledAction } from "./RecordEnabledAction";
vi.mock("bifrost", () => ({ useWorkflowMutation: () => ({ mutate: vi.fn() }), tables: { update: vi.fn() }, TableAccessDeniedError: class extends Error {} }));
afterEach(cleanup);
describe("record state action discovery", () => {
  it.each([[true, "Disable"], [false, "Enable"]] as const)("shows the action text when enabled=%s", (enabled, verb) => {
    render(<RecordEnabledAction table="docs-assets" recordKind="configurations" recordId="record-1" organizationId="org-1" name="Firewall" singular="Configuration" enabled={enabled} imported={false} disabled={false} onUpdated={vi.fn()} />);
    expect(screen.getByRole("button", { name: `${verb} configuration` })).toHaveTextContent(verb);
  });
});
