import { describe, expect, it, vi } from "vitest";
import { duplicatesInlineImage, loadPastedImageFile, preparePastedHtml } from "./pasted-images";

describe("mixed rich-text image pastes", () => {
  it("keeps surrounding Word HTML and gives inline clipboard files distinct in-place placeholders", () => {
    const first = new File(["one"], "image001.png", { type: "image/png" });
    const second = new File(["two"], "image002.png", { type: "image/png" });

    const prepared = preparePastedHtml(
      '<p>Before screenshot</p><p><img src="file:///C:/Temp/image001.png" alt="First screenshot"></p><p>Between screenshots</p><img src="cid:image002"><p>After screenshot</p>',
      [first, second],
      "word-1",
    );

    expect(prepared.html).toContain("Before screenshot");
    expect(prepared.html).toContain("Between screenshots");
    expect(prepared.html).toContain("After screenshot");
    expect(prepared.images).toEqual([
      expect.objectContaining({ file: first, placeholder: "about:blank#bifrost-paste-image-word-1-0", alt: "First screenshot" }),
      expect.objectContaining({ file: second, placeholder: "about:blank#bifrost-paste-image-word-1-1", alt: "" }),
    ]);
    expect(prepared.html).toContain('src="about:blank#bifrost-paste-image-word-1-0"');
    expect(prepared.html).toContain('src="about:blank#bifrost-paste-image-word-1-1"');
  });

  it("turns data image URLs into files without retaining the data URL in the inserted HTML", async () => {
    const prepared = preparePastedHtml('<p>Evidence <img src="data:image/png;base64,cG5n" alt="Diagram"></p>', []);

    expect(prepared.html).not.toContain("data:image");
    expect(prepared.images).toHaveLength(1);
    const file = await loadPastedImageFile(prepared.images[0]);
    expect({ type: file.type, size: file.size, name: file.name }).toEqual({ type: "image/png", size: 3, name: "pasted-image-1.png" });
  });

  it("fetches only http(s) image URLs as anonymous files", async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { "content-type": "image/png" } }));
    const prepared = preparePastedHtml('<p><img src="https://cdn.example.test/screenshot.png?version=3"></p>', []);

    const file = await loadPastedImageFile(prepared.images[0], fetcher);
    expect({ name: file.name, type: file.type, size: file.size }).toEqual({ name: "screenshot.png", type: "image/png", size: 3 });
    expect(fetcher).toHaveBeenCalledWith("https://cdn.example.test/screenshot.png?version=3", { credentials: "omit" });
  });

  it("keeps an unavailable image position but never fetches unsafe image schemes", async () => {
    const fetcher = vi.fn();
    const prepared = preparePastedHtml('<p>Text <img src="javascript:alert(1)" alt="Unsafe"></p>', []);

    expect(prepared.html).toContain('src="about:blank#bifrost-paste-image-paste-0"');
    await expect(loadPastedImageFile(prepared.images[0], fetcher)).rejects.toThrow("could not be imported safely");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("uses clipboard files before remote URLs and appends files that have no HTML image", () => {
    const first = new File(["one"], "authenticated.png", { type: "image/png" });
    const extra = new File(["two"], "extra.png", { type: "image/png" });
    const prepared = preparePastedHtml('<p>Notes <img src="https://word.example.test/authenticated.png"></p>', [first, extra], "word-2");

    expect(prepared.images).toHaveLength(2);
    expect(prepared.images[0].file).toBe(first);
    expect(prepared.images[1].file).toBe(extra);
    expect(prepared.html).toContain("Notes");
    expect(prepared.html).toContain('src="about:blank#bifrost-paste-image-word-2-1"');
  });
});

it("only drops surplus clipboard PNGs matching a successfully imported screenshot", async () => {
  const png = new File(["re-encoded"], "image.png", { type: "image/png" });
  const prepared = preparePastedHtml('<img src="data:image/png;base64,cG5n">'.repeat(2), [png]);
  expect(prepared.images.map(image => !!image.extra)).toEqual([false, false, true]);
  const embedded = await loadPastedImageFile(prepared.images[0]);
  expect(await duplicatesInlineImage(png, [embedded], async () => "same pixels")).toBe(true);
  expect(await duplicatesInlineImage(png, [embedded], async file => file.name)).toBe(false);
  expect(await duplicatesInlineImage(png, [embedded], async () => undefined)).toBe(false);
});
