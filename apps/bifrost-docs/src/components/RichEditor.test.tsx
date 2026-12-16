import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RichEditor } from "./RichEditor";
import { RichContent } from "./RichContent";

const managedImageMocks = vi.hoisted(() => ({
  get: vi.fn(),
  download: vi.fn(),
}));

vi.mock("bifrost", () => ({
  tables: { get: managedImageMocks.get },
  files: { download: managedImageMocks.download },
}));

// ProseMirror measures the focused selection in an animation frame. jsdom has no layout.
if (!Range.prototype.getClientRects) {
  Object.defineProperties(Range.prototype, {
    getClientRects: { configurable: true, value: () => [] },
    getBoundingClientRect: { configurable: true, value: () => new DOMRect() },
  });
}

describe("RichEditor", () => {
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

  beforeEach(() => {
    managedImageMocks.get.mockReset();
    managedImageMocks.download.mockReset();
  });

  it("round-trips inline references through HTML without storing resolved names", async () => {
    managedImageMocks.get.mockResolvedValue({ id: "site", data: { name: "Current office", organization_id: "org" } });
    const onChange = vi.fn();
    render(<RichEditor label="Content" authoredHtml organizationId="org"
      value='<p>Visit <span data-docs-record="locations:site">Old office</span></p>' onChange={onChange} />);
    expect(await screen.findByText("Current office")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Heading 2" }));
    await waitFor(() => expect(onChange).toHaveBeenCalled());
    const html = onChange.mock.calls.at(-1)?.[0];
    expect(html).toContain('data-docs-record="locations:site"');
    expect(html).not.toMatch(/Current office|Old office/);
  });

  it("keeps advanced formatting discoverable in a compact phone menu", async () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    render(<RichEditor label="Content" authoredHtml value="<p>Mobile draft</p>" onChange={vi.fn()} onImageUpload={vi.fn()} />);
    const more = await screen.findByRole("button", { name: "More formatting" });
    expect(more).toHaveTextContent("More");
    const toolbar = screen.getByRole("toolbar", { name: "Formatting" });
    expect(Array.from(toolbar.querySelectorAll("button")).at(-1)).toBe(more);
    expect(screen.queryByRole("button", { name: "Paste HTML" })).toBeNull();
    expect(screen.getByRole("button", { name: "Bold" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Insert table" })).not.toBeInTheDocument();
    fireEvent.click(more);
    expect(screen.getByRole("menuitem", { name: "Paste HTML" })).toBeVisible();
    expect(screen.getByRole("menuitem", { name: "Code view" })).toBeVisible();
    expect(screen.getByRole("menuitem", { name: "Insert table" })).toBeVisible();
    expect(screen.getByRole("menuitem", { name: "Insert image" })).toBeVisible();
    fireEvent.keyDown(screen.getByRole("menuitem", { name: "Insert table" }), { key: "Escape" });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(more).toHaveFocus();
    expect(screen.getByText("Mobile draft")).toBeVisible();
  });

  it("moves less common commands into More when the editor column narrows", async () => {
    let resize = () => {};
    vi.stubGlobal("ResizeObserver", class {
      constructor(callback: () => void) { resize = callback; }
      observe() {}
      disconnect() {}
    });
    render(<RichEditor label="Content" value="<p>Draft</p>" onChange={vi.fn()} onImageUpload={vi.fn()} />);
    const bar = await screen.findByRole("toolbar", { name: "Formatting" });
    bar.style.padding = "6px 8px";
    bar.style.columnGap = "2px";
    let width = 830;
    Object.defineProperty(bar, "clientWidth", { get: () => width });
    act(resize);
    expect(screen.getByRole("button", { name: "Insert image" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "More formatting" }));
    expect(screen.getByRole("menuitem", { name: "Add row" })).toBeVisible();
    width = 1400;
    act(resize);
    expect(screen.queryByRole("button", { name: "More formatting" })).toBeNull();
    expect(screen.getByRole("button", { name: "Add row" })).toBeVisible();
  });

  it("keeps native formatting through Code view, reload and the reader", async () => {
    const article = '<div style="background:#213858;padding:16px;position:fixed"><h2 style="color:white">Access</h2></div>'
      + '<table><tbody><tr><td style="padding:8px"><span style="background:#d5f3e4;border-radius:6px">Ready</span></td></tr></tbody></table>'
      + '<pre style="background:#1b2738;color:white"><code>Example</code></pre>';
    const change = vi.fn();
    const open = vi.fn();
    const view = render(<RichEditor authoredHtml label="Content" value={article} onChange={change} onHtmlOpenChange={open} />);
    await waitFor(() => expect(view.container.querySelector(".ProseMirror h2")).toHaveTextContent("Access"));
    const surface = view.container.querySelector(".ProseMirror")!;
    expect(surface.querySelector("div[style]")).toHaveStyle({ paddingTop: "16px" });
    expect(surface.querySelector("mark")).toBeNull();
    expect(surface.querySelector("td span")).toHaveStyle({ borderRadius: "6px" });
    fireEvent.click(screen.getByRole("button", { name: "Code view" }));
    expect(open).toHaveBeenCalledWith(true);
    expect(view.container.querySelector(".html-result pre")).toHaveStyle({ backgroundColor: "rgb(27, 39, 56)" });
    expect(view.container.querySelector(".html-result")?.innerHTML).not.toContain("position:");
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(open).toHaveBeenLastCalledWith(false);
    expect(change).not.toHaveBeenCalled();
    const saved = (surface as HTMLElement & { editor: { getHTML(): string } }).editor.getHTML();
    view.unmount();
    const reader = render(<RichContent authoredHtml html={saved} organizationId="org" />);
    await waitFor(() => expect(reader.container.querySelector(".rich-content div[style]")).toHaveStyle({ paddingTop: "16px" }));
    expect(reader.container.querySelector("td span")).toHaveStyle({ borderRadius: "6px" });
  });

  it("renders the toolbar and initial content", async () => {
    const onChange = vi.fn();
    render(<RichEditor label="Content" value="<p>Hello <strong>world</strong></p>" onChange={onChange} />);

    expect(await screen.findByRole("toolbar", { name: "Formatting" })).toBeInTheDocument();
    expect(await screen.findByText("world")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Bold" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Insert table" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Insert image" })).not.toBeInTheDocument();
  });

  it("inserts an explicit video and preserves it when a draft reopens", async () => {
    const onChange = vi.fn();
    vi.stubGlobal("prompt", () => "https://youtu.be/dQw4w9WgXcQ");
    const first = render(<RichEditor label="Content" value="<p>Training</p>" onChange={onChange} />);
    fireEvent.click(await screen.findByRole("button", { name: "Insert video" }));
    await waitFor(() => expect(onChange).toHaveBeenCalled());
    const html = onChange.mock.lastCall?.[0];
    expect(html).toContain("data-video-embed");
    expect(html).not.toContain("<iframe");
    first.unmount();
    const reopened = render(<RichEditor label="Content" value={html} onChange={vi.fn()} />);
    expect(await screen.findByRole("link", { name: /YouTube/ })).toHaveAttribute("data-video-embed");
    reopened.unmount();
    const reader = render(<RichContent organizationId="org-1" html={html + '<iframe src="https://example.org"></iframe>'} />);
    expect(await screen.findByTitle("Embedded YouTube video")).toHaveAttribute("src", "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ");
    expect(reader.container.querySelectorAll("iframe")).toHaveLength(1);
    expect(screen.getByRole("link", { name: /YouTube/ })).toHaveAttribute("href", "https://youtu.be/dQw4w9WgXcQ");
  });

  it("offers image upload only when an uploader is provided", async () => {
    const onChange = vi.fn();
    const onImageUpload = vi.fn().mockResolvedValue("bifrost-attachment:img-1");
    render(<RichEditor label="Content" value="<p>Hi</p>" onChange={onChange} onImageUpload={onImageUpload} />);

    expect(await screen.findByRole("button", { name: "Insert image" })).toBeInTheDocument();
  });

  it("uploads pasted image files through the uploader", async () => {
    const onChange = vi.fn();
    const onImageUpload = vi.fn().mockResolvedValue("bifrost-attachment:pasted-1");
    const createObjectURL = vi.fn(() => "blob:mock-preview");
    const original = URL.createObjectURL;
    Object.defineProperty(URL, "createObjectURL", { configurable: true, value: createObjectURL });
    try {
      const { container } = render(
        <RichEditor label="Content" value="<p>Paste target</p>" onChange={onChange} onImageUpload={onImageUpload} />,
      );

      const editable = await screen.findByText("Paste target");
      const file = new File(["fake-png-bytes"], "screenshot.png", { type: "image/png" });
      const paste = new Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(paste, "clipboardData", {
        value: { files: [file], types: ["Files"], getData: () => "" },
      });
      fireEvent(editable.closest(".tiptap") ?? editable, paste);

      await waitFor(() => expect(onImageUpload).toHaveBeenCalledWith(file));
      expect(container.querySelector('img[src^="blob:"]')).not.toBeNull();
    } finally {
      Object.defineProperty(URL, "createObjectURL", { configurable: true, value: original });
    }
  });

  it("keeps an image-only numbered step in place through upload and reload", async () => {
    const onChange = vi.fn();
    const onImageUpload = vi.fn().mockResolvedValue("bifrost-attachment:step");
    const original = URL.createObjectURL;
    URL.createObjectURL = vi.fn(() => "blob:step");
    try {
      const editor = render(<RichEditor label="Content" value="<p>Paste target</p>" onChange={onChange} onImageUpload={onImageUpload} />);
      const target = (await screen.findByText("Paste target")).closest(".tiptap")!;
      const html = '<p>Steps:</p><ol><li>Open the portal</li><li><img alt="Screenshot" src="data:image/png;base64,cG5n"></li><li>Click Save</li><li>Close the window</li></ol>';
      const paste = new Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(paste, "clipboardData", {
        value: { files: [], types: ["text/html"], getData: (type: string) => type === "text/html" ? html : "" },
      });
      fireEvent(target, paste);
      await waitFor(() => expect(onChange.mock.lastCall?.[0]).toContain("bifrost-attachment:step"));
      const saved = onChange.mock.lastCall![0];
      editor.unmount();
      const { container } = render(<RichEditor label="Content" value={saved} onChange={onChange} />);
      await screen.findByText("Click Save");
      const steps = container.querySelectorAll(".tiptap ol > li");
      expect(Array.from(steps, (step) => step.textContent)).toEqual(["Open the portal", "", "Click Save", "Close the window"]);
      expect(steps[1].querySelector("img")).toBeInTheDocument();
      expect(container.querySelector(".tiptap ul")).toBeNull();
    } finally {
      URL.createObjectURL = original;
    }
  });

  it("keeps mixed Word paste text and screenshot positions while uploading its images", async () => {
    const onChange = vi.fn();
    const onImageUpload = vi.fn()
      .mockResolvedValueOnce("bifrost-attachment:data-screenshot")
      .mockResolvedValueOnce("bifrost-attachment:clipboard-screenshot");
    const original = URL.createObjectURL;
    Object.defineProperty(URL, "createObjectURL", { configurable: true, value: vi.fn((file: File) => `blob:${file.name}`) });
    try {
      const { container } = render(
        <RichEditor label="Content" value="<p>Paste target</p>" onChange={onChange} onImageUpload={onImageUpload} />,
      );
      const target = (await screen.findByText("Paste target")).closest(".tiptap")!;
      const clipboardScreenshot = new File(["clipboard"], "authenticated.png", { type: "image/png" });
      const paste = new Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(paste, "clipboardData", {
        value: {
          files: [clipboardScreenshot],
          types: ["Files", "text/html"],
          getData: (type: string) => type === "text/html"
            ? '<p>Before</p><p><img src="data:image/png;base64,cG5n" alt="Data screenshot"></p><p>Between</p><img src="https://word.example.test/authenticated.png" alt="Clipboard screenshot"><p>After</p>'
            : "",
        },
      });
      fireEvent(target, paste);

      await waitFor(() => expect(onImageUpload).toHaveBeenCalledTimes(2));
      expect(onImageUpload.mock.calls[1][0]).toBe(clipboardScreenshot);
      await waitFor(() => {
        const html = String(onChange.mock.calls.at(-1)?.[0]);
        expect(html).toContain("Before");
        expect(html).toContain("Between");
        expect(html).toContain("After");
        expect(html).toContain("bifrost-attachment:data-screenshot");
        expect(html).toContain("bifrost-attachment:clipboard-screenshot");
        expect(html).not.toContain("data:image");
        expect(html).not.toContain("word.example.test");
        expect(html).not.toContain("about:blank#bifrost-paste-image");
        expect(html).not.toContain("bifrost-pending:");
      });
      expect(container.querySelectorAll('img[src^="blob:"]')).toHaveLength(2);
    } finally {
      Object.defineProperty(URL, "createObjectURL", { configurable: true, value: original });
    }
  });

  it("does not serialize an in-flight mixed-paste placeholder before its upload resolves", async () => {
    const onChange = vi.fn();
    let resolveUpload!: (reference: string) => void;
    const onImageUpload = vi.fn(() => new Promise<string>((resolve) => { resolveUpload = resolve; }));
    const original = URL.createObjectURL;
    Object.defineProperty(URL, "createObjectURL", { configurable: true, value: () => "blob:in-flight" });
    try {
      render(<RichEditor label="Content" value="<p>Paste target</p>" onChange={onChange} onImageUpload={onImageUpload} />);
      const target = (await screen.findByText("Paste target")).closest(".tiptap")!;
      const paste = new Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(paste, "clipboardData", {
        value: { files: [], types: ["text/html"], getData: () => '<p>Before <img src="data:image/png;base64,cG5n"></p><p>After</p>' },
      });
      fireEvent(target, paste);

      await waitFor(() => expect(onImageUpload).toHaveBeenCalledTimes(1));
      const whileUploading = String(onChange.mock.calls.at(-1)?.[0]);
      expect(whileUploading).toContain("Before");
      expect(whileUploading).toContain("After");
      expect(whileUploading).not.toContain("bifrost-pending:");
      expect(whileUploading).not.toContain("about:blank#bifrost-paste-image");
      expect(whileUploading).not.toContain("blob:in-flight");

      resolveUpload("bifrost-attachment:uploaded-after-save");
      await waitFor(() => expect(String(onChange.mock.calls.at(-1)?.[0])).toContain("bifrost-attachment:uploaded-after-save"));
    } finally {
      Object.defineProperty(URL, "createObjectURL", { configurable: true, value: original });
    }
  });

  it("keeps staged new-document image references when other content updates", async () => {
    const onChange = vi.fn();
    render(<RichEditor label="Content" authoredHtml value={'<p>Draft</p><img src="bifrost-pending:stage-image-1" alt="Staged">'} onChange={onChange} />);

    fireEvent.click(await screen.findByRole("button", { name: "Insert table" }));
    await waitFor(() => expect(String(onChange.mock.calls.at(-1)?.[0])).toContain("bifrost-pending:stage-image-1"));
  });

  it("keeps HTML text when a clipboard image file has no HTML image tag", async () => {
    const onChange = vi.fn();
    const screenshot = new File(["png"], "screenshot.png", { type: "image/png" });
    const original = URL.createObjectURL;
    Object.defineProperty(URL, "createObjectURL", { configurable: true, value: () => "blob:html-file" });
    try {
      render(<RichEditor label="Content" value="<p>Paste target</p>" onChange={onChange} onImageUpload={vi.fn().mockResolvedValue("bifrost-attachment:html-file")} />);
      const target = (await screen.findByText("Paste target")).closest(".tiptap")!;
      const paste = new Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(paste, "clipboardData", { value: { files: [screenshot], types: ["Files", "text/html"], getData: () => "<p>Word notes</p>" } });
      fireEvent(target, paste);

      await waitFor(() => {
        const html = String(onChange.mock.calls.at(-1)?.[0]);
        expect(html).toContain("Word notes");
        expect(html).toContain("bifrost-attachment:html-file");
      });
    } finally {
      Object.defineProperty(URL, "createObjectURL", { configurable: true, value: original });
    }
  });

  it("keeps a local upload preview when the controlled parent rerenders while the editor is blurred", async () => {
    const onImageUpload = vi.fn().mockResolvedValue("bifrost-attachment:pasted-1");
    const createObjectURL = vi.fn(() => "blob:controlled-preview");
    const original = URL.createObjectURL;
    Object.defineProperty(URL, "createObjectURL", { configurable: true, value: createObjectURL });
    function ControlledEditor() {
      const [value, setValue] = useState("<p>Paste target</p>");
      return <RichEditor label="Content" value={value} onChange={setValue} onImageUpload={onImageUpload} />;
    }
    try {
      const { container } = render(<ControlledEditor />);
      const target = (await screen.findByText("Paste target")).closest(".tiptap")!;
      fireEvent.blur(target);
      const file = new File(["fake-png-bytes"], "screenshot.png", { type: "image/png" });
      const paste = new Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(paste, "clipboardData", { value: { files: [file], types: ["Files"], getData: () => "" } });
      fireEvent(target, paste);

      await waitFor(() => expect(onImageUpload).toHaveBeenCalledWith(file));
      await waitFor(() => expect(container.querySelector('img[src="blob:controlled-preview"]')).not.toBeNull());
      expect(container.querySelector('img[src="bifrost-attachment:pasted-1"]')).toBeNull();
    } finally {
      Object.defineProperty(URL, "createObjectURL", { configurable: true, value: original });
    }
  });

  it("hydrates managed images through scoped metadata and serializes the attachment reference", async () => {
    managedImageMocks.get.mockResolvedValue({ id: "image-1", data: { organization_id: "org-1", storage_path: "org-1/itglue/documents/doc-1/image-1/network.png", storage_location: "docs-attachments" } });
    managedImageMocks.download.mockResolvedValue(new Blob(["image-bytes"], { type: "image/png" }));
    const onChange = vi.fn();
    const createObjectURL = vi.fn(() => "blob:hydrated-preview");
    const revokeObjectURL = vi.fn();
    const originalCreate = URL.createObjectURL;
    const originalRevoke = URL.revokeObjectURL;
    Object.defineProperty(URL, "createObjectURL", { configurable: true, value: createObjectURL });
    Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: revokeObjectURL });
    try {
      const { container, unmount } = render(<RichEditor label="Content" organizationId="org-1" value={'<p>Diagram</p><img src="bifrost-attachment:image-1" alt="Network map">'} onChange={onChange} />);
      await waitFor(() => expect(container.querySelector("img")).not.toBeNull());
      const image = container.querySelector("img")!;
      expect(image).not.toHaveAttribute("src", "bifrost-attachment:image-1");

      await waitFor(() => expect(image).toHaveAttribute("src", "blob:hydrated-preview"));
      expect(managedImageMocks.get).toHaveBeenCalledWith("docs-attachments", "image-1", "org-1");
      expect(managedImageMocks.download).toHaveBeenCalledWith("org-1/itglue/documents/doc-1/image-1/network.png", { location: "docs-attachments", scope: "org-1" });

      fireEvent.click(screen.getByRole("button", { name: "Insert table" }));
      await waitFor(() => expect(onChange).toHaveBeenCalled());
      const serialized = String(onChange.mock.calls.at(-1)?.[0]);
      expect(serialized).toContain('src="bifrost-attachment:image-1"');
      expect(serialized).not.toContain("blob:hydrated-preview");
      expect(serialized).not.toContain("data:image/");

      unmount();
      expect(revokeObjectURL).toHaveBeenCalledWith("blob:hydrated-preview");
    } finally {
      Object.defineProperty(URL, "createObjectURL", { configurable: true, value: originalCreate });
      Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: originalRevoke });
    }
  });

  it("keeps quarantined or foreign managed images unavailable without downloading them", async () => {
    managedImageMocks.get.mockResolvedValue({ id: "image-1", data: { organization_id: "org-2", quarantined: true, storage_path: "org-2/secret.png", storage_location: "docs-attachments" } });
    const { container } = render(<RichEditor label="Content" organizationId="org-1" value={'<p><img src="bifrost-attachment:image-1" alt="Network map"></p>'} onChange={vi.fn()} />);

    await waitFor(() => expect(container.querySelector("img")).not.toBeNull());
    const image = container.querySelector("img")!;
    await waitFor(() => expect(image).toHaveAttribute("alt", "Network map — image unavailable"));
    expect(image).not.toHaveAttribute("src", "bifrost-attachment:image-1");
    expect(managedImageMocks.get).toHaveBeenCalledWith("docs-attachments", "image-1", "org-1");
    expect(managedImageMocks.download).not.toHaveBeenCalled();
    expect(container.querySelector('img[src^="bifrost-"]')).toBeNull();
  });

  it("uploads a dropped image once through the uploader", async () => {
    const onChange = vi.fn();
    const onImageUpload = vi.fn().mockResolvedValue("bifrost-attachment:dropped-1");
    const createObjectURL = vi.fn(() => "blob:dropped-preview");
    const original = URL.createObjectURL;
    Object.defineProperty(URL, "createObjectURL", { configurable: true, value: createObjectURL });
    try {
      const { container } = render(<RichEditor label="Content" value="<p>Drop target</p>" onChange={onChange} onImageUpload={onImageUpload} />);
      const target = (await screen.findByText("Drop target")).closest(".tiptap")!;
      const originalElementFromPoint = document.elementFromPoint;
      Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => target });
      const file = new File(["fake-png-bytes"], "dropped.png", { type: "image/png" });
      const drop = new Event("drop", { bubbles: true, cancelable: true });
      Object.defineProperty(drop, "dataTransfer", { value: { files: [file], types: ["Files"], getData: () => "" } });
      fireEvent(target, drop);

      await waitFor(() => expect(onImageUpload).toHaveBeenCalledTimes(1));
      expect(onImageUpload).toHaveBeenCalledWith(file);
      expect(container.querySelectorAll('img[src^="blob:"]')).toHaveLength(1);
      Object.defineProperty(document, "elementFromPoint", { configurable: true, value: originalElementFromPoint });
    } finally {
      Object.defineProperty(URL, "createObjectURL", { configurable: true, value: original });
    }
  });

  it("rejects unsafe dropped images before upload", async () => {
    const onImageUpload = vi.fn().mockResolvedValue("bifrost-attachment:svg-1");
    render(<RichEditor label="Content" value="<p>Drop target</p>" onChange={vi.fn()} onImageUpload={onImageUpload} />);
    const target = (await screen.findByText("Drop target")).closest(".tiptap")!;
    const originalElementFromPoint = document.elementFromPoint;
    Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => target });
    const file = new File(["<svg />"], "unsafe.svg", { type: "image/svg+xml" });
    const drop = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(drop, "dataTransfer", { value: { files: [file], types: ["Files"], getData: () => "" } });
    try {
      fireEvent(target, drop);
      expect(await screen.findByRole("alert")).toHaveTextContent("PNG, JPEG, GIF, WebP, or AVIF");
      expect(onImageUpload).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(document, "elementFromPoint", { configurable: true, value: originalElementFromPoint });
    }
  });

  it("ignores pastes without image files", async () => {
    const onChange = vi.fn();
    const onImageUpload = vi.fn().mockResolvedValue("bifrost-attachment:pasted-1");
    render(<RichEditor label="Content" value="<p>Hi</p>" onChange={onChange} onImageUpload={onImageUpload} />);

    const editable = await screen.findByText("Hi");
    const paste = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(paste, "clipboardData", { value: { files: [], types: [], getData: () => "" } });
    fireEvent(editable.closest(".tiptap") ?? editable, paste);

    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(onImageUpload).not.toHaveBeenCalled();
  });
});
