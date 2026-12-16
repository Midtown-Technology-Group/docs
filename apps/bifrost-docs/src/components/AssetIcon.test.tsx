import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { assetIconName, AssetIconPicker } from "./AssetIcon";

afterEach(cleanup);
it("recognizes stored icon names and safely falls back for unknown imports", () => {
  expect(assetIconName("hard-drive")).toBe("HardDrive");
  expect(assetIconName("Server")).toBe("Server");
  expect(assetIconName("constructor")).toBe("Layers");
});
it("changes a configuration icon only on an explicit selection", () => {
  const change = vi.fn();
  render(<AssetIconPicker value="Server" onChange={change} />);
  fireEvent.click(screen.getByRole("button", { name: "Choose icon, Server" }));
  expect(screen.getByRole("button", { name: "Server" })).toHaveAttribute("aria-pressed", "true");
  expect(change).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Network" }));
  expect(change).toHaveBeenCalledWith("Network");
});
