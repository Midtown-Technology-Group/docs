import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ mutate: vi.fn() }));
vi.mock("bifrost", () => ({ useWorkflowMutation: () => ({ mutate: mocks.mutate, loading: false }) }));
import { SecretField } from "./SecretField";
import { canSeeType } from "@/lib/docs-settings";

afterEach(() => { cleanup(); mocks.mutate.mockReset(); });

describe("SecretField", () => {
  it("keeps the value hidden until revealed and reveals through the audited workflow", async () => {
    mocks.mutate.mockResolvedValue({ password: "s3cret", notes: "Front desk", has_otp: false });
    render(<SecretField passwordId="pw-1" hasPassword hasTotp={false} canEdit={false} />);
    expect(screen.queryByText("s3cret")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Reveal password" }));
    expect(await screen.findByText("s3cret")).toBeInTheDocument();
    expect(screen.getByText("Front desk")).toBeInTheDocument();
    expect(mocks.mutate).toHaveBeenCalledWith({ password_id: "pw-1", field: "password" });
    fireEvent.click(screen.getByRole("button", { name: "Hide password" }));
    expect(screen.queryByText("s3cret")).not.toBeInTheDocument();
  });

  it("shows a live one-time code without exposing the seed", async () => {
    mocks.mutate.mockResolvedValue({ otp_code: "123456", expires_in: 20 });
    render(<SecretField passwordId="pw-1" hasPassword={false} hasTotp canEdit={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Show one-time code" }));
    expect(await screen.findByText("123 456")).toBeInTheDocument();
    expect(mocks.mutate).toHaveBeenCalledWith({ password_id: "pw-1", field: "otp" });
  });

  it("surfaces a denied reveal", async () => {
    mocks.mutate.mockRejectedValue(new Error("Your access does not include this kind of record"));
    render(<SecretField passwordId="pw-1" hasPassword hasTotp={false} canEdit />);
    fireEvent.click(screen.getByRole("button", { name: "Reveal password" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("does not include");
    expect(screen.getByRole("button", { name: /Change password/ })).toBeInTheDocument();
  });
});

describe("canSeeType", () => {
  it("applies core, wildcard and per-asset grants", () => {
    const access = { allTypes: false, loaded: true, types: new Set(["documents", "asset-1"]) };
    expect(canSeeType(access, "documents")).toBe(true);
    expect(canSeeType(access, "passwords")).toBe(false);
    expect(canSeeType(access, "flexible-assets", "asset-1")).toBe(true);
    expect(canSeeType(access, "flexible-assets", "asset-2")).toBe(false);
    expect(canSeeType({ ...access, types: new Set(["flexible-assets:*"]) }, "flexible-assets", "asset-2")).toBe(true);
    expect(canSeeType({ allTypes: true, loaded: true, types: new Set() }, "passwords")).toBe(true);
  });
});
