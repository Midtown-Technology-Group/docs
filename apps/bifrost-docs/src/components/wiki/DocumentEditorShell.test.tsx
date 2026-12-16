import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { DocumentEditorShell } from "./DocumentEditorShell";

beforeAll(() => {
  // jsdom does not implement modal dialogs; BfDialog only needs open/close to toggle the attribute.
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) { this.removeAttribute("open"); };
});
afterEach(cleanup);

function Shell({ dirty = false, saving = false, imageBusy = false, onSave = vi.fn(), onCancel = vi.fn(), initialTitle = "Runbook" }: { dirty?: boolean; saving?: boolean; imageBusy?: boolean; onSave?: () => void; onCancel?: () => void; initialTitle?: string }) {
  const [title, setTitle] = useState(initialTitle);
  return <DocumentEditorShell imageBusy={imageBusy} heading="Editing" title={title} onTitleChange={setTitle} dirty={dirty || title !== initialTitle} saving={saving} saveLabel="Save"
    onSave={onSave} onCancel={onCancel} properties={<label>Folder<select aria-label="Folder" /></label>} notices={<p>Notice</p>}
    editor={<div className="ProseMirror" tabIndex={-1} aria-label="Document content" contentEditable suppressContentEditableWarning />} />;
}

describe("DocumentEditorShell", () => {
  it("saves with Ctrl+S or Cmd+S and ignores the shortcut while saving", () => {
    const onSave = vi.fn();
    const view = render(<Shell onSave={onSave} />);

    const ctrl = fireEvent.keyDown(window, { key: "s", ctrlKey: true });
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(ctrl).toBe(false); // the browser's own save dialog is prevented
    fireEvent.keyDown(window, { key: "S", metaKey: true });
    expect(onSave).toHaveBeenCalledTimes(2);
    fireEvent.keyDown(window, { key: "s" });
    expect(onSave).toHaveBeenCalledTimes(2);

    view.rerender(<Shell onSave={onSave} imageBusy />);
    fireEvent.keyDown(window, { key: "s", ctrlKey: true });
    expect(onSave).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("button", { name: "Adding images…" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeEnabled();

    view.rerender(<Shell onSave={onSave} saving />);
    fireEvent.keyDown(window, { key: "s", ctrlKey: true });
    expect(onSave).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("button", { name: "Saving…" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
  });

  it("cancels immediately when clean", () => {
    const onCancel = vi.fn();
    render(<Shell onCancel={onCancel} />);
    expect(screen.getByRole("toolbar", { name: "Editing" })).not.toHaveTextContent("Unsaved changes");

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("asks before discarding dirty changes from Cancel or Escape", () => {
    const onCancel = vi.fn();
    render(<Shell onCancel={onCancel} />);
    fireEvent.change(screen.getByRole("textbox", { name: "Title" }), { target: { value: "Runbook v2" } });
    expect(screen.getByRole("toolbar", { name: "Editing" })).toHaveTextContent("Editing · Unsaved changes");

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    let dialog = screen.getByRole("dialog", { name: "Discard your changes?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Keep editing" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(onCancel).not.toHaveBeenCalled();
    expect(screen.getByRole("textbox", { name: "Title" })).toHaveValue("Runbook v2");

    const handled = new KeyboardEvent("keydown", { key: "Escape", cancelable: true });
    handled.preventDefault();
    fireEvent(window, handled);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    fireEvent.keyDown(window, { key: "Escape" });
    dialog = screen.getByRole("dialog", { name: "Discard your changes?" });
    // Escape inside the open confirmation does not stack another request.
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    fireEvent.click(within(dialog).getByRole("button", { name: "Discard changes" }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("guards page unload only while dirty", () => {
    const view = render(<Shell />);
    const clean = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(clean);
    expect(clean.defaultPrevented).toBe(false);

    view.rerender(<Shell dirty />);
    const dirty = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(dirty);
    expect(dirty.defaultPrevented).toBe(true);
  });

  it("keeps the title to a single line and moves focus to the body on Enter", () => {
    render(<Shell initialTitle="" />);
    const title = screen.getByRole("textbox", { name: "Title" });
    expect(title).toHaveAttribute("placeholder", "Untitled");
    fireEvent.change(title, { target: { value: "Line one\nline two" } });
    expect(title).toHaveValue("Line one line two");

    fireEvent.keyDown(title, { key: "Enter" });
    expect(screen.getByLabelText("Document content")).toHaveFocus();
  });

  it("renders notices, properties, and the editor surface, and saves from the toolbar", () => {
    const onSave = vi.fn();
    render(<Shell onSave={onSave} />);
    expect(screen.getByText("Notice")).toBeInTheDocument();
    expect(screen.getByLabelText("Folder")).toBeInTheDocument();
    expect(screen.getByText("⌘/Ctrl + S to save")).toBeInTheDocument();
    fireEvent.click(within(screen.getByRole("toolbar", { name: "Editing" })).getByRole("button", { name: "Save" }));
    expect(onSave).toHaveBeenCalledTimes(1);
  });
});
