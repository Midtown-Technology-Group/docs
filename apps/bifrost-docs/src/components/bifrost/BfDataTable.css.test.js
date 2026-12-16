import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const read = (path) => readFileSync(resolve(process.cwd(), path), "utf8");

describe("BfDataTable shared styles", () => {
  it("caps every table's scroll region to the viewport so the body scrolls inside the table", () => {
    const css = read("src/components/bifrost/BfDataTable.css");
    expect(css).toMatch(/\.bds-data-table__scroller \{[^}]*max-height: var\(--bds-data-table-max-height, max\(16rem, calc\(100dvh/);
    expect(css).toMatch(/\.bds-data-table__scroller \{[^}]*overflow: auto/);
    expect(read("src/components/bifrost/components.css")).toMatch(/\.bds-data-table thead\.is-sticky \{ position: sticky; top: 0;/);
  });

  it("clamps primitive cell text to two lines by default", () => {
    const css = read("src/components/bifrost/BfDataTable.css");
    expect(css).toMatch(/\.bds-data-table__cell-text \{[^}]*-webkit-line-clamp: var\(--bds-cell-lines, 2\)/);
  });

  it("keeps raw <table> and <select> markup out of application code", () => {
    // Only the shared design-system components (src/components/bifrost) may render these elements.
    const root = resolve(process.cwd(), "src");
    const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)]);
    const sources = walk(root).filter((file) => /\.tsx$/.test(file) && !/\.test\./.test(file) && !relative(root, file).startsWith("components/bifrost/"));
    expect(sources.length).toBeGreaterThan(20);
    for (const file of sources) {
      const text = readFileSync(file, "utf8");
      expect(text, relative(root, file)).not.toMatch(/<select[\s>]/);
      expect(text, relative(root, file)).not.toMatch(/<table[\s>]/);
    }
  });
});
