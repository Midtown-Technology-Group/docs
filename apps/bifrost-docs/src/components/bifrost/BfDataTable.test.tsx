// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BfDataTable } from "./BfDataTable";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("BfDataTable row navigation", () => {
  it("reveals overflow guidance and keyboard access only while columns overflow", () => {
    let width = 320;
    let notify = () => {};
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) { return this.classList.contains("bds-data-table__scroller") ? width : 0; });
    vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockImplementation(function (this: HTMLElement) { return this.classList.contains("bds-data-table__scroller") ? 700 : 0; });
    vi.stubGlobal("ResizeObserver", class {
      constructor(callback: () => void) { notify = callback; }
      observe() {}
      disconnect() {}
    });
    render(<BfDataTable rows={[{ id: "record-1", name: "Firewall" }]} columns={[{ id: "name", header: "Name", accessor: "name" }]} getRowId={row => row.id} ariaLabel="Configurations" />);
    const scroller = screen.getByRole("region", { name: "Configurations" });
    expect(scroller.getAttribute("tabindex")).toBe("0");
    const hint = screen.getByText("Scroll horizontally to see more columns.");
    expect(scroller.getAttribute("aria-describedby")).toBe(hint.id);
    width = 900;
    act(() => notify());
    expect(screen.queryByText("Scroll horizontally to see more columns.")).toBeNull();
    expect(scroller.getAttribute("aria-describedby")).toBeNull();
  });

  it("reserves a minimum width for every data column when dynamic field hints exceed the table width", () => {
    render(<BfDataTable
      rows={[{ id: "asset-1", name: "Core switch", type: "Network", rack: "A-01", serial: "ABC-123", owner: "Infrastructure", updated: "Today" }]}
      columns={[
        { id: "name", header: "Name", accessor: "name" },
        { id: "type", header: "Type", accessor: "type", width: "20%" },
        { id: "rack", header: "Rack", accessor: "rack", width: "18%" },
        { id: "serial", header: "Serial", accessor: "serial", width: "18%" },
        { id: "owner", header: "Owner", accessor: "owner", width: "18%" },
        { id: "updated", header: "Updated", accessor: "updated", width: "18%" },
      ]}
      getRowId={(row) => row.id}
      selection="multiple"
      ariaLabel="Flexible assets"
    />);

    const table = screen.getByRole("table", { name: "Flexible assets" });
    expect(table.classList.contains("bds-data-table__table")).toBe(true);
    expect(table.closest(".bds-data-table")?.getAttribute("style")).toContain("--bds-data-table-min-width: max(100%, 906px)");
  });

  it("exposes an accessible first-cell action without changing table row semantics", () => {
    const open = vi.fn();
    render(<BfDataTable
      rows={[{ id: "doc-1", name: "VPN runbook" }]}
      columns={[{ id: "name", header: "Document", accessor: "name" }]}
      getRowId={(row) => row.id}
      onRowActivate={open}
    />);

    const row = screen.getByRole("row", { name: /VPN runbook/ });
    expect(row.getAttribute("tabindex")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open VPN runbook" }));
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("selects through the padded checkbox label without opening the record", () => {
    const open = vi.fn();
    const selected = vi.fn();
    render(<BfDataTable
      rows={[{ id: "doc-1", name: "VPN runbook" }]}
      columns={[{ id: "name", header: "Document", accessor: "name" }]}
      getRowId={(row) => row.id}
      selection="multiple"
      onSelectionChange={selected}
      onRowActivate={open}
    />);
    const checkbox = screen.getByRole("checkbox", { name: "Select row doc-1" });
    const target = checkbox.closest("label");
    expect(target).not.toBeNull();
    fireEvent.click(target!);
    expect(selected).toHaveBeenCalledWith(["doc-1"]);
    expect(open).not.toHaveBeenCalled();
  });

  it("selects only eligible rows when selecting all visible rows", () => {
    const onSelectionChange = vi.fn();
    render(<BfDataTable
      rows={[{ id: "native", eligible: true }, { id: "source", eligible: false }]}
      columns={[{ id: "id", header: "Document", accessor: "id" }]}
      getRowId={(row) => row.id}
      selection="multiple"
      selectedRowIds={[]}
      onSelectionChange={onSelectionChange}
      isRowSelectable={(row) => row.eligible}
    />);

    expect((screen.getByRole("checkbox", { name: "Select row source" }) as HTMLInputElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("checkbox", { name: "Select all eligible visible rows" }));
    expect(onSelectionChange).toHaveBeenCalledWith(["native"]);
  });

  it("scrolls its body inside a viewport-capped region with a sticky header by default", () => {
    render(<BfDataTable rows={[{ id: "type-1", name: "Firewall" }]} columns={[{ id: "name", header: "Name", accessor: "name" }]} getRowId={(row) => row.id} ariaLabel="Configuration types" />);
    const scroller = screen.getByRole("region", { name: "Configuration types" });
    expect(scroller.classList.contains("bds-data-table__scroller")).toBe(true);
    // No inline override: the shared stylesheet's viewport cap applies to every table.
    expect(scroller.getAttribute("style")).toBeNull();
    expect(scroller.querySelector("thead")?.classList.contains("is-sticky")).toBe(true);
  });

  it("honours an explicit height cap", () => {
    render(<BfDataTable rows={[]} columns={[{ id: "name", header: "Name", accessor: "name" }]} getRowId={() => "x"} ariaLabel="Findings" maxHeight="20rem" />);
    expect(screen.getByRole("region", { name: "Findings" }).style.maxHeight).toBe("20rem");
  });

  it("clamps long primitive cell text and keeps the full value in a tooltip", () => {
    const notes = "Line one of a very long note.\nLine two keeps going with more detail than a table row should show.\nLine three.";
    render(<BfDataTable rows={[{ id: "asset-1", name: "Core switch", notes }]} columns={[{ id: "name", header: "Name", accessor: "name" }, { id: "notes", header: "Notes", accessor: "notes" }, { id: "raw", header: "Raw", accessor: "notes", clampLines: 0 }]} getRowId={(row) => row.id} ariaLabel="Custom assets" />);
    const clamped = screen.getAllByText((_, element) => element?.classList.contains("bds-data-table__cell-text") === true && element.textContent === notes);
    expect(clamped).toHaveLength(1);
    expect(clamped[0].getAttribute("title")).toBe(notes);
    expect(clamped[0].getAttribute("data-clamp")).toBe("1");
  });

  it("always renders the organization column first while the record name keeps the row action", () => {
    const open = vi.fn();
    render(<BfDataTable
      rows={[{ id: "pw-1", name: "Domain admin", organization: "Contoso" }]}
      columns={[{ id: "name", header: "Password", accessor: "name" }, { id: "updated", header: "Updated", accessor: () => "Today" }, { id: "organization", header: "Organization", accessor: "organization" }]}
      getRowId={(row) => row.id}
      ariaLabel="Global passwords"
      onRowActivate={open}
    />);
    const headers = screen.getAllByRole("columnheader").map((header) => header.textContent);
    expect(headers).toEqual(["Organization", "Password", "Updated"]);
    const cells = screen.getAllByRole("cell");
    expect(cells[0].textContent).toBe("Contoso");
    fireEvent.click(screen.getByRole("button", { name: "Open Domain admin" }));
    expect(open).toHaveBeenCalledTimes(1);
  });
});
