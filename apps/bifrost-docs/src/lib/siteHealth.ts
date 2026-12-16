/** Live domain and certificate health written by functions/site_monitor.py. */
import { useEffect, useState } from "react";
import { tables } from "@/lib/data";
import { queryAllPages, type TableQuery } from "@/lib/table-query";

export const SITE_CHECKS_TABLE = "docs-site-checks";
export const DNS_CHANGES_TABLE = "docs-dns-changes";
export const DASH_TILES_TABLE = "docs-dash-tiles";
export const SITE_CHECK_NOW = "functions/site_monitor.py::docs_site_check_now";

export type HealthStatus = "ok" | "warning" | "critical" | "unknown";
export type SiteTypeKey = "domains" | "ssl-certificates";
export type Finding = { level: HealthStatus; text: string };

export type TlsResult = {
  reachable?: boolean; error?: string; trusted?: boolean; trust_error?: string | null; hostname_match?: boolean;
  issuer?: string | null; issuer_cn?: string | null; subject?: string | null; not_before?: string; not_after?: string;
  sans?: string[]; serial?: string; address?: string; port?: number; ms?: number;
};
export type RegistrationResult = {
  verified?: boolean; registered?: boolean; error?: string; expires_at?: string | null; registered_at?: string | null;
  registrar?: string | null; nameservers?: string[]; statuses?: string[]; registered_domain?: string;
};
export type WebResult = {
  state?: "up" | "down" | "error" | "protected" | "restricted" | "no_site"; status?: number; title?: string | null;
  final_url?: string; requested?: string; server?: string | null; ms?: number; redirects?: number; detail?: string;
};

export type SiteCheck = {
  id: string;
  organization_id: string;
  type_key: SiteTypeKey;
  target_id: string;
  target_name?: string | null;
  host?: string | null;
  port?: number | null;
  restricted?: boolean;
  status: HealthStatus;
  summary?: string;
  findings?: Finding[];
  checked_at?: string;
  tls?: TlsResult | null;
  cert_expires_at?: string | null;
  cert_issuer?: string | null;
  cert_trusted?: boolean | null;
  cert_live?: boolean | null;
  registration?: RegistrationResult | null;
  registration_expires_at?: string | null;
  registrar?: string | null;
  nameservers?: string[] | null;
  dns?: Record<string, string[]> | null;
  dns_changed_at?: string | null;
  web?: WebResult | null;
  web_state?: WebResult["state"] | null;
  web_status?: number | null;
  web_title?: string | null;
  web_final_url?: string | null;
};

export type DnsChange = { id: string; detected_at: string; changes: Array<{ record_type: string; added: string[]; removed: string[] }> };

export type DashTile = {
  id: string; source_key: string; title: string; status: HealthStatus; value?: string; message?: string; detail?: string;
  html?: string; link?: string; updated_at?: string; stale_after_hours?: number; sort?: number;
};

const query = tables.query as unknown as TableQuery;
const DAY = 86_400_000;

function rows<T>(documents: Array<{ id: string; data?: Record<string, unknown> }> | null): T[] {
  return (documents ?? []).map((document) => ({ ...(document.data ?? {}), id: document.id }) as T);
}

type Load<T> = { data: T; loading: boolean; error: string };

function useLoad<T>(key: string | null, initial: T, run: (isCurrent: () => boolean) => Promise<T | null>, refresh = 0): Load<T> {
  const [state, setState] = useState<Load<T>>({ data: initial, loading: Boolean(key), error: "" });
  useEffect(() => {
    if (!key) { setState({ data: initial, loading: false, error: "" }); return; }
    let active = true;
    setState((current) => ({ ...current, loading: true, error: "" }));
    run(() => active)
      .then((data) => { if (active) setState({ data: data ?? initial, loading: false, error: "" }); })
      .catch((failure: unknown) => { if (active) setState({ data: initial, loading: false, error: failure instanceof Error ? failure.message : String(failure) }); });
    return () => { active = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, refresh]);
  return state;
}

/** Every check of one type, for one organization or (organizationId empty) everything the viewer can read. */
export function useSiteChecks(typeKey: SiteTypeKey | null, organizationId: string, refresh = 0) {
  return useLoad<SiteCheck[]>(typeKey ? `${typeKey}:${organizationId}` : null, [], async (isCurrent) => {
    const where: Record<string, unknown> = { type_key: typeKey };
    if (organizationId) where.organization_id = organizationId;
    const documents = await queryAllPages(query, SITE_CHECKS_TABLE, { where }, { pageSize: 500, isCurrent });
    return documents === null ? null : rows<SiteCheck>(documents);
  }, refresh);
}

export function useSiteCheck(targetId: string, organizationId: string, refresh = 0) {
  return useLoad<SiteCheck | null>(targetId ? `${targetId}:${organizationId}` : null, null, async () => {
    const document = await tables.get(SITE_CHECKS_TABLE, targetId, organizationId || undefined);
    return document?.data ? ({ ...document.data, id: targetId } as SiteCheck) : null;
  }, refresh);
}

export function useDnsChanges(domainId: string | null, organizationId: string, refresh = 0) {
  return useLoad<DnsChange[]>(domainId ? `${domainId}:${organizationId}` : null, [], async () => {
    const result = await query(DNS_CHANGES_TABLE, { where: { domain_id: domainId, ...(organizationId ? { organization_id: organizationId } : {}) }, order_by: "detected_at", order_dir: "desc", limit: 25, offset: 0 });
    return rows<DnsChange>(result.documents ?? []);
  }, refresh);
}

export function useDashTiles(organizationId: string) {
  return useLoad<DashTile[]>(organizationId || null, [], async () => {
    const result = await query(DASH_TILES_TABLE, { where: { organization_id: organizationId }, limit: 50, offset: 0, skip_count: true });
    return rows<DashTile>(result.documents ?? []).sort((a, b) => (a.sort ?? 100) - (b.sort ?? 100) || a.title.localeCompare(b.title));
  });
}

// ------------------------------------------------------------------ formatting

export function daysUntil(value: unknown, now = Date.now()): number | null {
  if (typeof value !== "string" || !value) return null;
  const at = new Date(value).valueOf();
  return Number.isNaN(at) ? null : Math.floor((at - now) / DAY);
}

/** "in 12 days", "today", "3 days ago". */
export function daysPhrase(days: number | null): string {
  if (days === null) return "—";
  if (days === 0) return "today";
  if (days > 0) return `in ${days.toLocaleString()} day${days === 1 ? "" : "s"}`;
  return `${(-days).toLocaleString()} day${days === -1 ? "" : "s"} ago`;
}

/** Health of an expiry date with the same thresholds as the backend. */
export function expiryLevel(days: number | null, warnDays: number, critDays: number): HealthStatus {
  if (days === null) return "unknown";
  if (days <= critDays) return "critical";
  return days <= warnDays ? "warning" : "ok";
}

export const CERT_LEVELS = [30, 7] as const;
export const REGISTRATION_LEVELS = [45, 14] as const;

export function shortDate(value: unknown): string {
  if (typeof value !== "string" || !value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? "—" : new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" }).format(date);
}

export function ago(value: unknown, now = Date.now()): string {
  if (typeof value !== "string" || !value) return "never";
  const at = new Date(value).valueOf();
  if (Number.isNaN(at)) return "never";
  const minutes = Math.max(0, Math.round((now - at) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 36) return `${hours} hour${hours === 1 ? "" : "s"} ago`;
  const days = Math.round(hours / 24);
  return `${days} day${days === 1 ? "" : "s"} ago`;
}

export const STATUS_LABEL: Record<HealthStatus, string> = { ok: "Healthy", warning: "Needs attention", critical: "Urgent", unknown: "Not checkable" };
export const WEB_LABEL: Record<NonNullable<WebResult["state"]>, string> = {
  up: "Online", down: "Not responding", error: "Error", protected: "Online (bot protection)", restricted: "Online (sign-in required)", no_site: "No website",
};
export function webLevel(state: WebResult["state"] | null | undefined): HealthStatus {
  return state === "down" || state === "error" ? "warning" : state === "no_site" || !state ? "unknown" : "ok";
}

const RANK: Record<HealthStatus, number> = { critical: 0, warning: 1, unknown: 2, ok: 3 };
/** Most urgent first, then soonest expiry, then name. */
export function compareChecks(a: SiteCheck, b: SiteCheck): number {
  const rank = RANK[a.status] - RANK[b.status];
  if (rank) return rank;
  const soonest = (check: SiteCheck) => Math.min(daysUntil(check.cert_expires_at) ?? Infinity, daysUntil(check.registration_expires_at) ?? Infinity);
  const expiry = soonest(a) - soonest(b);
  if (expiry && Number.isFinite(expiry)) return expiry;
  return String(a.target_name ?? "").localeCompare(String(b.target_name ?? ""));
}

export function isStale(tile: Pick<DashTile, "updated_at" | "stale_after_hours">, now = Date.now()): boolean {
  if (!tile.updated_at) return true;
  const at = new Date(tile.updated_at).valueOf();
  return Number.isNaN(at) || now - at > (tile.stale_after_hours ?? 36) * 3_600_000;
}

// ------------------------------------------------------------------ signals

export type SignalStatus = HealthStatus | "info";
export type Signal = { key: "cert" | "domain" | "web" | "dns"; label: string; value: string; status: SignalStatus; detail: string };

function monthYear(value: unknown): string {
  if (typeof value !== "string" || !value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? "—" : new Intl.DateTimeFormat(undefined, { month: "short", year: "numeric" }).format(date);
}

/** One short, coloured badge per thing we track. The words live in `detail` (a tooltip), not on the card. */
export function signals(check: SiteCheck, now = Date.now()): Signal[] {
  const out: Signal[] = [];
  const tls = check.tls ?? {};
  const certDays = daysUntil(check.cert_expires_at, now);
  if (tls.reachable) {
    const trustProblem = check.cert_trusted === false ? `Not trusted: ${tls.trust_error ?? "verification failed"}` : tls.hostname_match === false ? "Does not cover this hostname" : "";
    out.push({
      key: "cert", label: "Cert",
      value: certDays === null ? "—" : certDays < 0 ? "Expired" : `${certDays}d`,
      status: trustProblem ? worstOf("warning", expiryLevel(certDays, ...CERT_LEVELS)) : expiryLevel(certDays, ...CERT_LEVELS),
      detail: [trustProblem, check.cert_expires_at ? `Expires ${shortDate(check.cert_expires_at)}` : "", tls.issuer ?? ""].filter(Boolean).join(" · "),
    });
  } else if (check.cert_expires_at) {
    out.push({ key: "cert", label: "Cert", value: certDays !== null && certDays < 0 ? "Expired" : `${certDays}d`, status: certDays !== null && certDays < 0 ? "warning" : expiryLevel(certDays, ...CERT_LEVELS), detail: `Stored certificate, not reachable live · expires ${shortDate(check.cert_expires_at)}` });
  } else if (check.type_key === "ssl-certificates" || check.web_state !== "no_site") {
    out.push({ key: "cert", label: "Cert", value: "—", status: "unknown", detail: tls.error ?? "Not checked" });
  }
  if (check.type_key === "domains") {
    const registration = check.registration ?? {};
    const regDays = daysUntil(check.registration_expires_at, now);
    if (registration.registered === false) out.push({ key: "domain", label: "Domain", value: "Lapsed", status: "warning", detail: "Not registered. Archive the record if it is no longer used." });
    else if (check.registration_expires_at) out.push({ key: "domain", label: "Renews", value: monthYear(check.registration_expires_at), status: expiryLevel(regDays, ...REGISTRATION_LEVELS), detail: `${shortDate(check.registration_expires_at)}${check.registrar ? ` · ${check.registrar}` : ""}` });
    else out.push({ key: "domain", label: "Renews", value: "—", status: "unknown", detail: registration.error ?? "Not checked" });
    const state = check.web_state ?? "no_site";
    const httpOnly = (state === "up" || state === "restricted") && String(check.web_final_url ?? "").startsWith("http://");
    out.push({
      key: "web", label: "Web",
      value: state === "no_site" ? "None" : state === "down" ? "Down" : httpOnly ? "HTTP" : check.web_status ? String(check.web_status) : "—",
      status: httpOnly ? "warning" : state === "no_site" ? "unknown" : webLevel(state),
      detail: httpOnly ? "Served without HTTPS" : [WEB_LABEL[state], check.web_title ?? ""].filter(Boolean).join(" · "),
    });
    const changed = daysUntil(check.dns_changed_at, now);
    if (changed !== null && changed >= -7) out.push({ key: "dns", label: "DNS", value: "Changed", status: "info", detail: `DNS changed ${ago(check.dns_changed_at, now)}` });
  }
  return out;
}

function worstOf(a: HealthStatus, b: HealthStatus): HealthStatus {
  const order: HealthStatus[] = ["ok", "unknown", "warning", "critical"];
  return order.indexOf(a) >= order.indexOf(b) ? a : b;
}
