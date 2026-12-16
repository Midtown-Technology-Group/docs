import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Link, MemoryRouter } from "react-router-dom";
import { RecordDrawers, useRecordDrawer } from "./DetailDrawer";

vi.mock("./layout/useDocsOrganizations", () => ({
  useDocsOrganizations: () => ({ organizationId: "demo", viewerId: "reader" }),
}));
afterEach(cleanup);

function Triggers() {
  const open = useRecordDrawer();
  return <>
    <button onClick={() => open?.({ kind: "flexible-assets", id: "edge", typeId: "router", orgId: "demo" })}>Gateway</button>
    <button onClick={() => open?.({ kind: "documents", id: "guide", orgId: "demo" })}>Guide</button>
    <Link to="/elsewhere">Leave</Link>
  </>;
}

it("keeps the underlying record mounted and clears drawer history on navigation", () => {
  render(<MemoryRouter basename="/docs" initialEntries={["/docs/list"]}>
    <RecordDrawers render={target => <p>{target.id}</p>}><Triggers /></RecordDrawers>
  </MemoryRouter>);
  fireEvent.click(screen.getByText("Gateway"));
  const asset = screen.getByText("edge");
  expect(screen.getByLabelText("Open in new tab")).toHaveAttribute("href", "/docs/org/demo/assets/router/edge");
  fireEvent.click(screen.getByText("Guide"));
  expect(screen.getAllByRole("dialog")).toHaveLength(2);
  expect(screen.getAllByLabelText("Open in new tab")[1]).toHaveAttribute("href", "/docs/org/demo/documents/guide");
  fireEvent.click(screen.getByLabelText("Back to previous record"));
  expect(screen.getByText("edge")).toBe(asset);
  expect(screen.queryByText("guide")).toBeNull();
  fireEvent.click(screen.getByText("Leave"));
  expect(screen.queryByRole("dialog")).toBeNull();
});
