import { relativeTime } from "@/components/wiki/DocumentReader";

/**
 * Dates in tables: recent changes read as "3 hours ago", older ones as a short date
 * (year only when it differs). The exact timestamp is always in the tooltip.
 */
export function TableDate({ value }: { value: unknown }) {
  const relative = relativeTime(value);
  if (!relative || typeof value !== "string") return <span className="bds-data-table__empty" aria-label="None">—</span>;
  const date = new Date(value);
  const recent = Math.abs(Date.now() - date.valueOf()) < 7 * 86_400_000;
  const label = recent ? relative.label : new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", ...(date.getFullYear() === new Date().getFullYear() ? {} : { year: "numeric" }) }).format(date);
  return <time className="bds-cell-date" dateTime={value} title={relative.exact}>{label}</time>;
}

const ACTIVE_STATUSES = new Set(["active", "enabled", "in use", "deployed", "production"]);

/** A status word as a small coloured pill; active-like statuses are green, everything else neutral. */
export function StatusPill({ value }: { value: unknown }) {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text) return <span className="bds-data-table__empty" aria-label="None">—</span>;
  return <span className="bds-status" data-tone={ACTIVE_STATUSES.has(text.toLowerCase()) ? "success" : "neutral"}>{text}</span>;
}
