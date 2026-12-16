import "@testing-library/jest-dom/vitest";
import { useState } from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { NavigationOrder } from "./NavigationOrder";

afterEach(cleanup);
function Editor({ canEdit = true }) {
  const [layout, change] = useState({
    can_edit: canEdit, unsectioned: [] as string[],
    sections: [{ id: "one", name: "Core", items: ["documents", "asset:config"] }, { id: "two", name: "Network", items: [] }],
  });
  return <NavigationOrder layout={layout} itemName={key => key === "documents" ? "Documents" : "Configurations"} onChange={change} />;
}
it("reorders sections and moves an asset into an empty section by keyboard", () => {
  render(<Editor />);
  const move = (name: string, key: string) => fireEvent.keyDown(screen.getByRole("button", { name }), { key });
  move("Move Configurations", "ArrowDown");
  const network = screen.getByRole("region", { name: "Network" });
  expect(within(network).getByText("Configurations")).toBeVisible();
  move("Move Network section", "ArrowUp");
  expect(screen.getAllByRole("region")[0]).toBe(network);
  move("Move Documents", "ArrowUp");
  expect(within(network).getByText("Documents")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Delete Network section" }));
  const other = screen.getByRole("region", { name: "Unsectioned" });
  expect(within(other).getByText("Configurations")).toBeVisible();
  expect(within(other).getByText("Documents")).toBeVisible();
});
it("omits handles and editing controls for read-only layouts", () => {
  render(<Editor canEdit={false} />);
  expect(screen.queryByRole("button")).toBeNull();
  expect(screen.queryByRole("textbox")).toBeNull();
});
