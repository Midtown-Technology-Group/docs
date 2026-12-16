// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BfSelect } from "./BfSelect";

afterEach(cleanup);

describe("BfSelect", () => {
  it("renders the styled combobox trigger instead of a native select", () => {
    const onValueChange = vi.fn();
    const { container } = render(<BfSelect label="Organization" value="" onValueChange={onValueChange} options={[{ value: "", label: "Choose an organization" }, { value: "org-a", label: "Contoso" }]} />);
    expect(container.querySelector("select")).toBeNull();
    const trigger = screen.getByRole("combobox", { name: "Organization" });
    expect(trigger).toHaveClass("bds-combobox__trigger");
    expect(trigger).toHaveTextContent("Choose an organization");
    fireEvent.click(trigger);
    expect(screen.queryByRole("searchbox")).toBeNull();
    fireEvent.click(screen.getByRole("option", { name: "Contoso" }));
    expect(onValueChange).toHaveBeenCalledWith("org-a");
  });

  it("supports keyboard selection without a search box", () => {
    const onValueChange = vi.fn();
    render(<BfSelect label="Status" value="a" onValueChange={onValueChange} options={[{ value: "a", label: "Active" }, { value: "b", label: "Retired" }]} />);
    fireEvent.click(screen.getByRole("combobox", { name: "Status" }));
    const list = screen.getByRole("listbox");
    fireEvent.keyDown(list, { key: "ArrowDown" });
    fireEvent.keyDown(list, { key: "Enter" });
    expect(onValueChange).toHaveBeenCalledWith("b");
  });

  it("adds search for long lists", () => {
    const options = Array.from({ length: 12 }, (_, index) => ({ value: `org-${index}`, label: `Organization ${index}` }));
    render(<BfSelect label="Organization" value="" onValueChange={vi.fn()} options={options} />);
    fireEvent.click(screen.getByRole("combobox", { name: "Organization" }));
    expect(screen.getByRole("searchbox", { name: "Search organization" })).toBeInTheDocument();
  });
});
