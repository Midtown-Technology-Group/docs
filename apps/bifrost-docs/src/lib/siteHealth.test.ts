import { renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useSiteCheck, ago, compareChecks, daysPhrase, daysUntil, expiryLevel, isStale, type SiteCheck } from "./siteHealth";

vi.mock("bifrost", () => ({ tables: { get: async () => null } }));

const now = Date.parse("2026-12-01T12:00:00Z");
const check = (over: Partial<SiteCheck>): SiteCheck => ({ id: "x", organization_id: "o", type_key: "domains", target_id: "x", status: "ok", ...over });

describe("site health helpers", () => {
  it("counts days and phrases them", () => {
    expect(daysUntil("2026-12-11T12:00:00Z", now)).toBe(10);
    expect(daysPhrase(10)).toBe("in 10 days");
    expect(daysPhrase(-1)).toBe("1 day ago");
    expect(daysPhrase(0)).toBe("today");
    expect(daysUntil(null, now)).toBeNull();
  });
  it("grades expiries like the backend", () => {
    expect(expiryLevel(5, 30, 7)).toBe("critical");
    expect(expiryLevel(20, 30, 7)).toBe("warning");
    expect(expiryLevel(200, 30, 7)).toBe("ok");
    expect(expiryLevel(null, 30, 7)).toBe("unknown");
  });
  it("orders urgent and soon-expiring first", () => {
    const list = [
      check({ id: "ok-late", target_name: "b", cert_expires_at: "2027-06-01T00:00:00Z" }),
      check({ id: "warn", status: "warning", target_name: "z" }),
      check({ id: "ok-soon", target_name: "a", cert_expires_at: "2027-01-01T00:00:00Z" }),
      check({ id: "crit", status: "critical", target_name: "y" }),
      check({ id: "unknown", status: "unknown", target_name: "c" }),
    ].sort(compareChecks);
    expect(list.map((item) => item.id)).toEqual(["crit", "warn", "unknown", "ok-soon", "ok-late"]);
  });
  it("marks tiles stale and describes ages", () => {
    expect(isStale({ updated_at: "2026-11-29T12:00:00Z", stale_after_hours: 36 }, now)).toBe(true);
    expect(isStale({ updated_at: "2026-12-01T06:00:00Z", stale_after_hours: 36 }, now)).toBe(false);
    expect(ago("2026-12-01T09:00:00Z", now)).toBe("3 hours ago");
    expect(ago(undefined, now)).toBe("never");
  });
});

import { signals } from "./siteHealth";

describe("signals", () => {
  it("gives one short badge per tracked thing", () => {
    const list = signals(check({
      tls: { reachable: true, trusted: false, trust_error: "Hostname mismatch" }, cert_trusted: false, cert_expires_at: "2027-03-01T00:00:00Z",
      registration: { verified: true, registered: true }, registration_expires_at: "2026-12-08T00:00:00Z", registrar: "NameCheap",
      web_state: "up", web_status: 200, web_final_url: "https://example.com/", dns_changed_at: "2026-11-30T12:00:00Z",
    }), now);
    expect(list.map((item) => [item.key, item.value, item.status])).toEqual([
      ["cert", "89d", "warning"], ["domain", expect.any(String), "critical"], ["web", "200", "ok"], ["dns", "Changed", "info"],
    ]);
    expect(list[0].detail).toContain("Not trusted: Hostname mismatch");
  });
  it("marks lapsed domains and plain-HTTP sites", () => {
    const list = signals(check({ registration: { verified: true, registered: false }, web_state: "up", web_status: 200, web_final_url: "http://example.com/" }), now);
    expect(list.find((item) => item.key === "domain")).toMatchObject({ value: "Lapsed", status: "warning" });
    expect(list.find((item) => item.key === "web")).toMatchObject({ value: "HTTP", status: "warning" });
  });
});

it("finishes loading when a new site has no health check yet", async () => {
  const { result, unmount } = renderHook(() => useSiteCheck("new", "org"));
  await waitFor(() => expect(result.current.loading).toBe(false));
  expect(result.current).toEqual({ data: null, loading: false, error: "" });
  unmount();
});
