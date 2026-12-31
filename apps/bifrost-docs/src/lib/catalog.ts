export type CatalogKind =
  | "documents"
  | "passwords"
  | "locations"
  | "domains"
  | "ssl-certificates"
  | "flexible-asset-types"
  | "flexible-assets"
  | "document-folders"
  | "password-folders";

export type CatalogEntry = {
  kind: CatalogKind;
  label: string;
  singular: string;
  table: string;
  description: string;
  searchField: string;
  searchLabel: string;
  sourceUrl?: boolean;
  folder?: boolean;
};

/** Configurations are a regular, globally shared flexible asset type. */
export const CONFIGURATION_ASSET_TYPE_ID = "07c81ea7-d387-5ea2-a7e8-11e74fe59ad9";

/** Translate retained Configuration URLs into the matching ordinary asset view. */
export function legacyConfigurationPath(pathname: string): string | null {
  const scoped = pathname.match(/^\/org\/([^/]+)\/configurations(?:\/([^/]+))?\/?$/);
  if (scoped) {
    const [, organizationId, recordId] = scoped;
    return recordId
      ? `/org/${encodeURIComponent(organizationId)}/assets/${CONFIGURATION_ASSET_TYPE_ID}/${encodeURIComponent(recordId)}`
      : `/org/${encodeURIComponent(organizationId)}/assets/${CONFIGURATION_ASSET_TYPE_ID}`;
  }
  const record = pathname.match(/^\/configurations\/([^/]+)\/?$/);
  if (record) return `/flexible-assets/${encodeURIComponent(record[1])}`;
  return /^\/configurations\/?$/.test(pathname) ? `/browse?type=flexible-assets&assetType=${CONFIGURATION_ASSET_TYPE_ID}` : null;
}


export const catalogEntries: CatalogEntry[] = [
  { kind: "documents", label: "Documents", singular: "Document", table: "docs-documents", description: "Runbooks, guides, and organization documentation.", searchField: "name", searchLabel: "document name", sourceUrl: true },
  { kind: "passwords", label: "Passwords", singular: "Password", table: "docs-passwords", description: "Credentials, one-time codes, and sign-in links.", searchField: "name", searchLabel: "record name", sourceUrl: true },
  { kind: "locations", label: "Locations", singular: "Location", table: "docs-locations", description: "Offices, sites, and other places you support.", searchField: "name", searchLabel: "location name" },
  { kind: "domains", label: "Domains", singular: "Domain", table: "docs-domains", description: "Registered domains, registrars, and renewal dates.", searchField: "name", searchLabel: "domain name", sourceUrl: true },
  { kind: "ssl-certificates", label: "SSL certificates", singular: "SSL certificate", table: "docs-ssl-certificates", description: "Certificates, the hosts they protect, and when they expire.", searchField: "name", searchLabel: "certificate name", sourceUrl: true },
  { kind: "flexible-asset-types", label: "Flexible asset types", singular: "Flexible asset type", table: "docs-flexible-asset-types", description: "Custom asset types and field definitions.", searchField: "name", searchLabel: "asset type name" },
  { kind: "flexible-assets", label: "Assets", singular: "Asset", table: "docs-assets", description: "Structured documentation organized by asset type.", searchField: "name", searchLabel: "asset name" },
  { kind: "document-folders", label: "Document folders", singular: "Document folder", table: "docs-document-folders", description: "Folders for organizing documents.", searchField: "name", searchLabel: "folder name", folder: true },
  { kind: "password-folders", label: "Password folders", singular: "Password folder", table: "docs-password-folders", description: "Folders for organizing password metadata.", searchField: "name", searchLabel: "folder name", folder: true },
];

export function catalogEntry(kind: CatalogKind | "configurations"): CatalogEntry {
  // Search and relationship consumers can still resolve legacy Configuration
  // references while App redirects their URLs to the ordinary asset type.
  const entry = catalogEntries.find((candidate) => candidate.kind === (kind === "configurations" ? "flexible-assets" : kind));
  if (!entry) throw new Error(`Unknown catalog kind: ${kind}`);
  return entry;
}

export function isCatalogKind(value: string | null): value is CatalogKind {
  return catalogEntries.some((entry) => entry.kind === value);
}

export function catalogSearchWhere(entry: CatalogEntry, term: string): Record<string, { contains: string }> | undefined {
  const normalized = term.trim();
  return normalized ? { [entry.searchField]: { contains: normalized } } : undefined;
}

/** Legacy native rows without this field are enabled; exclude only explicit false. */
export function enabledRecordWhere(): Record<string, unknown> {
  return { is_enabled: { ne: false } };
}

export function catalogEnabledWhere(kind: CatalogKind, showDisabled = false): Record<string, unknown> {
  if (showDisabled) return {};
  // Archived records (including archived IT Glue passwords) stay out of lists until asked for.
  if (["documents", "passwords", "domains", "ssl-certificates"].includes(kind)) return { archived: { ne: true } };
  return ["locations", "flexible-assets"].includes(kind) ? enabledRecordWhere() : {};
}

const relationshipRoutes: Record<string, CatalogKind> = {
  documents: "documents",
  document: "documents",
  passwords: "passwords",
  password: "passwords",
  // Preserve legacy relationship links. The route redirects to the Configuration asset type.
  configurations: "flexible-assets",
  configuration: "flexible-assets",
  locations: "locations",
  location: "locations",
  domains: "domains",
  domain: "domains",
  ssl_certificates: "ssl-certificates",
  ssl_certificate: "ssl-certificates",
  sslcertificate: "ssl-certificates",
  "ssl-certificates": "ssl-certificates",
  flexible_assets: "flexible-assets",
  flexible_asset: "flexible-assets",
  "flexible-assets": "flexible-assets",
  flexible_asset_types: "flexible-asset-types",
  flexible_asset_type: "flexible-asset-types",
  document_folders: "document-folders",
  password_folders: "password-folders",
};

export function relatedRecordEntry(type: unknown): CatalogEntry | null {
  const normalizedType = typeof type === "string" ? type.trim().toLowerCase() : "";
  const kind = relationshipRoutes[normalizedType];
  return kind ? catalogEntry(kind) : null;
}

export function relatedRecordPath(type: unknown, id: unknown): string | null {
  const normalizedType = typeof type === "string" ? type.trim().toLowerCase() : "";
  const entry = relatedRecordEntry(normalizedType);
  const normalizedId = typeof id === "string" ? id.trim() : "";
  if (!entry || !normalizedId) return null;
  // Existing relationship links remain valid and are redirected by App to the
  // ordinary Configuration flexible-asset type.
  return ["configuration", "configurations"].includes(normalizedType)
    ? `/configurations/${encodeURIComponent(normalizedId)}`
    : `/${entry.kind}/${encodeURIComponent(normalizedId)}`;
}

/** Lowercase a record label for use mid-sentence, keeping acronyms such as "SSL". */
export function lowerLabel(label: string): string {
  return label.split(" ").map((word) => (/^[A-Z]{2,}$/.test(word) ? word : word.toLowerCase())).join(" ");
}

/** Identical query arguments let the home tiles share the sidebar's scoped reads. */
export function coreCountTargets(organizationId: string): Array<{ key: string; table: string; where: Record<string, unknown> }> {
  const targets: Array<{ key: string; table: string; where: Record<string, unknown> }> = (["passwords", "locations", "documents", "domains", "ssl-certificates"] as const).map(key => ({
    key, table: catalogEntry(key).table,
    where: { ...enabledRecordWhere(), ...(organizationId ? { organization_id: organizationId } : {}), ...catalogEnabledWhere(key) },
  }));
  // Racks have their own pages and lifecycle, not the catalog's enabled and archived states.
  return [...targets, { key: "racks", table: "docs-racks", where: organizationId ? { organization_id: organizationId } : {} }];
}
