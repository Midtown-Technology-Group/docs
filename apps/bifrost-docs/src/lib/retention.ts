/** How long a finished export or runbook file is kept. The backend enforces 1–14 days. */
export const RETENTION_DEFAULT_DAYS = 7;
const DAY_CHOICES = [1, 2, 3, 5, 7, 10, 14];

export const RETENTION_OPTIONS = DAY_CHOICES.map((days) => ({ value: String(days), label: days === 1 ? "1 day" : `${days} days` }));

/** "Expires in 3 days", "Expires in 5 hours", "Expired" — relative to now. */
export function expiresLabel(expiresAt: unknown, now = Date.now()): string {
  if (typeof expiresAt !== "string" || !expiresAt) return "—";
  const at = new Date(expiresAt).valueOf();
  if (Number.isNaN(at)) return "—";
  const left = at - now;
  if (left <= 0) return "Expired";
  const hours = Math.floor(left / 3_600_000);
  if (hours < 1) return "Expires within the hour";
  if (hours < 48) return `Expires in ${hours} hour${hours === 1 ? "" : "s"}`;
  const days = Math.floor(hours / 24);
  return `Expires in ${days} days`;
}
