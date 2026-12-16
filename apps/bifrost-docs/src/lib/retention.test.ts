import { describe, expect, it } from "vitest";
import { expiresLabel, RETENTION_OPTIONS } from "./retention";

describe("retention", () => {
  const now = Date.parse("2026-12-01T12:00:00Z");
  it("offers 1 to 14 days", () => {
    expect(RETENTION_OPTIONS[0]).toEqual({ value: "1", label: "1 day" });
    expect(RETENTION_OPTIONS.at(-1)).toEqual({ value: "14", label: "14 days" });
  });
  it("describes time left", () => {
    expect(expiresLabel("2026-12-01T11:00:00Z", now)).toBe("Expired");
    expect(expiresLabel("2026-12-01T12:30:00Z", now)).toBe("Expires within the hour");
    expect(expiresLabel("2026-12-02T12:00:00Z", now)).toBe("Expires in 24 hours");
    expect(expiresLabel("2026-12-08T12:00:00Z", now)).toBe("Expires in 7 days");
    expect(expiresLabel(null, now)).toBe("—");
  });
});
