import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { ROLE_COLUMNS, ROLE_ROWS, roleMatrixMarkdown } from "./roleMatrix";

const DOC = resolve(process.cwd(), "../../docs/ROLES.md");

describe("role matrix", () => {
  it("keeps docs/ROLES.md in sync (UPDATE_ROLES=1 npx vitest run src/lib/roleMatrix.test.ts regenerates it)", () => {
    const expected = roleMatrixMarkdown();
    if (process.env.UPDATE_ROLES) writeFileSync(DOC, expected);
    expect(existsSync(DOC) ? readFileSync(DOC, "utf8") : "").toBe(expected);
  });

  it("gives every action one cell per role and never lets a role do less than the one below it", () => {
    for (const row of ROLE_ROWS) {
      expect(row.cells).toHaveLength(ROLE_COLUMNS.length);
      for (const offset of [0, 3]) {
        const [reader, editor, admin] = row.cells.slice(offset, offset + 3).map(Boolean);
        expect(!reader || editor, row.action).toBe(true);
        expect(!editor || admin, row.action).toBe(true);
      }
    }
  });
});
