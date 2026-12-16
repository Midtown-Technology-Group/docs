import { afterEach } from "vitest";

// Cached reads and tab snapshots must not leak between tests that mock different data.
// Imported lazily so each test file's vi.mock("bifrost") applies first.
afterEach(async () => {
  (await import("@/lib/data")).clearDataCache();
  try { window.sessionStorage.clear(); } catch { /* not a browser environment */ }
});

if (typeof HTMLDialogElement !== "undefined") {
  HTMLDialogElement.prototype.showModal ??= function () { this.open = true; };
  HTMLDialogElement.prototype.close ??= function () { this.open = false; };
}
