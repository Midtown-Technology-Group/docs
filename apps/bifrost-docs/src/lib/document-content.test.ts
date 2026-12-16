import { describe, expect, it } from "vitest";
import { extractHeadings, hasDocumentContent, looksLikeHtml, splitDocumentContent } from "./document-content";

describe("document content blocks", () => {
  it("isolates fenced mermaid while preserving surrounding text", () => {
    expect(splitDocumentContent("Before\n```mermaid\ngraph TD\n  A --> B\n```\nAfter")).toEqual([
      { kind: "text", value: "Before\n" },
      { kind: "mermaid", value: "graph TD\n  A --> B" },
      { kind: "text", value: "\nAfter" },
    ]);
  });

  it("leaves unclosed and non-mermaid fences as plain text", () => {
    expect(splitDocumentContent("```mermaid\ngraph TD\nA --> B")).toEqual([{ kind: "text", value: "```mermaid\ngraph TD\nA --> B" }]);
    expect(splitDocumentContent("```html\n<script>alert(1)</script>\n```")).toEqual([{ kind: "text", value: "```html\n<script>alert(1)</script>\n```" }]);
  });

  it("detects rendered HTML and extracts headings with stable ids", () => {
    expect(looksLikeHtml("<h1>Title</h1><p>Body</p>")).toBe(true);
    expect(looksLikeHtml("Just plain text")).toBe(false);
    // Imported documents can be only images or inline markup.
    expect(looksLikeHtml('<img src="bifrost-attachment:a1" alt="Rack.jpg">\n<img src="bifrost-attachment:b2">')).toBe(true);
    expect(looksLikeHtml("<strong>VPN</strong> uses <a href=\"https://x\">this portal</a>")).toBe(true);
    expect(looksLikeHtml("if a < b and c > d")).toBe(false);
    expect(extractHeadings("<h1>Title</h1><p>x</p><h2>Sub <em>section</em></h2>")).toEqual([
      { level: 1, text: "Title", id: "doc-heading-1-title" },
      { level: 2, text: "Sub section", id: "doc-heading-2-sub-section" },
    ]);
    expect(extractHeadings("No headings here")).toEqual([]);
  });


  it("detects visible text or images without treating empty markup as content", () => {
    expect(hasDocumentContent("<p>Body</p>")).toBe(true);
    expect(hasDocumentContent('<img src="bifrost-attachment:a1">')).toBe(true);
    expect(hasDocumentContent("plain text")).toBe(true);
    expect(hasDocumentContent("<p> </p><div></div>")).toBe(false);
  });
});
