import DOMPurify from "dompurify";
import { describe, expect, it } from "vitest";
import { sanitizeTileHtml } from "./tileHtml";

const clean = (html: string) => sanitizeTileHtml(DOMPurify, html);

describe("sanitizeTileHtml", () => {
  it("keeps layout markup and inline styles", () => {
    const out = clean('<table><tr><td style="color: var(--bf-danger)">3</td></tr></table><ul><li><strong>x</strong></li></ul>');
    expect(out).toContain('style="color: var(--bf-danger)"');
    expect(out).toContain("<strong>x</strong>");
  });

  it("strips scripts, handlers, stylesheets, frames and forms", () => {
    const out = clean('<img src="x" onerror="alert(1)"><script>alert(1)</script><style>body{}</style><iframe src="https://e.com"></iframe><form><input></form><a href="javascript:alert(1)">x</a>');
    expect(out).not.toMatch(/onerror|<script|<style|<iframe|<form|<input|javascript:/i);
  });

  it("opens external links in a new tab and keeps app paths", () => {
    const out = clean('<a href="https://halo.example.com/t/1" target="_self">t</a><a href="/org/1/domains">d</a><a href="http://plain.example">p</a><a href="//evil.example">e</a>');
    expect(out).toContain('href="https://halo.example.com/t/1" target="_blank" rel="noopener noreferrer"');
    expect(out).toContain('<a href="/org/1/domains">d</a>');
    expect(out).not.toMatch(/plain\.example|evil\.example/);
  });
});
