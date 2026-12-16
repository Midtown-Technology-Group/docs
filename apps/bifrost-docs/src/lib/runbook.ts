/**
 * Runbook job helpers.
 *
 * Runbooks are generated server-side (functions/exports.py::docs_runbook_*) as
 * one standalone HTML file. The browser only offers filter choices, read
 * through the caller's own table session so the table policies decide which
 * folders and asset types each organization shows.
 */
import { queryAllPages, type TableDocument, type TableQuery } from "./table-query";

export type RunbookKind = "documents" | "locations" | "passwords" | "domains" | "ssl_certificates" | "flexible_assets";

export const RUNBOOK_KINDS: Array<{ kind: RunbookKind; label: string; description: string }> = [
  { kind: "documents", label: "Documents", description: "Full document bodies with images, grouped by folder; each starts on a new page." },
  { kind: "locations", label: "Locations", description: "Addresses and phone numbers." },
  { kind: "passwords", label: "Passwords (metadata only)", description: "Names, usernames, and URLs. Password values are never included." },
  { kind: "domains", label: "Domains", description: "Registrars and expiry dates." },
  { kind: "ssl_certificates", label: "SSL certificates", description: "Hosts, issuers, and validity (no certificate data)." },
  { kind: "flexible_assets", label: "Assets", description: "Configuration and other asset records grouped by type." },
];

const text = (value: unknown) => typeof value === "string" ? value.trim() : "";
const data = (row: TableDocument) => row.data ?? {};

export function folderPaths(folders: TableDocument[]) {
  const byId = new Map(folders.map((folder) => [folder.id, data(folder)]));
  const path = (id: string, depth = 0): string => {
    const folder = byId.get(id);
    if (!folder || depth > 32) return "";
    const parent = text(folder.parent_id);
    const name = text(folder.name) || "Untitled folder";
    return parent && parent !== id ? [path(parent, depth + 1), name].filter(Boolean).join(" / ") : name;
  };
  return new Map(folders.map((folder) => [folder.id, path(folder.id)]));
}

/**
 * Folder and asset-type choices for the selected organizations. Keys are
 * `${organizationId}:${id}`; `${organizationId}:` is "unfiled documents".
 * A chosen folder includes its subfolders.
 */
export async function loadRunbookChoices(query: TableQuery, organizations: Array<{ id: string; name: string }>) {
  const folders: Array<{ key: string; label: string }> = [];
  const assetTypes: Array<{ key: string; label: string }> = [];
  // Asset types are shared by every organization: load the library once.
  const typeRows = await queryAllPages(query, "docs-flexible-asset-types", { order_by: "name", order_dir: "asc" }).catch(() => []);
  const customTypeRows = typeRows ?? [];
  await Promise.all(organizations.map(async (organization) => {
    const prefix = organizations.length > 1 ? `${organization.name} · ` : "";
    const folderRows = await queryAllPages(query, "docs-document-folders", { where: { organization_id: organization.id }, order_by: "name", order_dir: "asc" }).catch(() => []);
    folders.push({ key: `${organization.id}:`, label: `${prefix}Unfiled documents` });
    for (const [id, path] of folderPaths(folderRows ?? [])) folders.push({ key: `${organization.id}:${id}`, label: `${prefix}${path}` });
    for (const row of customTypeRows) assetTypes.push({ key: `${organization.id}:${row.id}`, label: `${prefix}${text(data(row).name) || "Untitled type"}` });
  }));
  folders.sort((left, right) => left.label.localeCompare(right.label));
  assetTypes.sort((left, right) => left.label.localeCompare(right.label));
  return { folders, assetTypes };
}
