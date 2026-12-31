import { RecordDrawers, recordPath, useRecordDrawer, type RecordTarget } from "./components/DetailDrawer";
import { useRecord, flatten, type Row, type TableDocument } from "./lib/useRecord";
import { RecordChip } from "./components/RecordChip";
import { documentReferences } from "./lib/recordReferences";
import { assetIcon } from "@/components/AssetIcon";
import { FormEvent, useEffect, useMemo, useRef, useState, isValidElement, type ReactNode } from "react";
import { FileAccessDeniedError, FilePolicyError, TableAccessDeniedError, files, useBifrostContext, useWorkflowQuery } from "bifrost";
import { tables, useFreshOnRefresh, useWorkflowMutation } from "@/lib/data";
import { Archive, History, Globe, CalendarClock, ArchiveRestore, ArrowLeft, CheckCircle2, Clock3, Cloud, Copy, Download, ExternalLink, FileText, FolderOpen, KeyRound, Layers, Layers3, Link2, List, Loader2, Lock, MapPin, Network, Paperclip, PenLine, Pencil, Play, Plus, Printer, RefreshCw, RotateCcw, Server, ShieldCheck, Trash2, Upload, XCircle } from "lucide-react";
import { Link, Navigate, NavLink, Outlet, Route, Routes, useHref, useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { BfAlert } from "./components/bifrost/BfAlert";
import { BfButton } from "./components/bifrost/BfButton";
import { BfDataTable, type BfDataColumn, type BfDataTableSort } from "./components/bifrost/BfDataTable";
import { BfDialog } from "./components/bifrost/BfDialog";
import { BfCombobox, BfMultiSelect, type BfComboboxOption } from "./components/bifrost/BfCombobox";
import { BfRadioGroup, BfSwitch } from "./components/bifrost/BfSelection";
import { BfChip } from "./components/bifrost/BfChip";
import { BfTextField, BfTextarea } from "./components/bifrost/BfField";
import { BfSelect } from "./components/bifrost/BfSelect";
import { CONFIGURATION_ASSET_TYPE_ID, catalogEntries, catalogEntry, catalogSearchWhere, catalogEnabledWhere, isCatalogKind, legacyConfigurationPath, relatedRecordEntry, relatedRecordPath, type CatalogEntry, type CatalogKind, lowerLabel } from "./lib/catalog";
import { AppShell } from "./components/layout/AppShell";
import { trackRecentRecord } from "./components/layout/recentRecords";
import { ADMINISTRATION_PATH, AdministrationPage } from "./pages/AdministrationPage";
import { AuditTrailPage } from "./pages/AuditTrailPage";
import { RUNBOOK_PATH, RunbookPage } from "./pages/RunbookPage";
import { EXPORTS_PATH, ExportsPage } from "./pages/ExportsPage";
import { DocumentWorkspace } from "./components/DocumentWorkspace";
import { RichField } from "./components/RichField";
import { RichEditor } from "./components/RichEditor";
import { DocumentBody, RichContent } from "./components/RichContent";
import { AssetTypeGrid, AssetTypeLink } from "./components/AssetTypeGrid";
import { UtilityCard } from "./components/UtilityCard";
import { RecordEnabledAction } from "./components/RecordEnabledAction";
import { BfActionMenu } from "./components/bifrost/BfActionMenu";
import { DocumentBreadcrumbs, DocumentReaderLayout, relativeTime } from "./components/wiki/DocumentReader";
import { type ReaderHeading } from "./lib/document-html";
import { FolderOverview } from "./components/wiki/FolderOverview";
import { IntegrationCard, integrationCards } from "./components/records/IntegrationCard";
import { useIntegrationBranding } from "./components/IntegrationBrand";
import { LinkedTraitValue, PropertySection, RecordCrumbs, RecordLayout, safeHref, type PropertyRow } from "./components/records/RecordSheet";
import { DocumentDetails, useDocumentDetails } from "./components/wiki/DocumentDetails";
import { DocumentEditorShell } from "./components/wiki/DocumentEditorShell";
import { useMediaQuery } from "./lib/use-media-query";
import { useDocsSettings } from "./lib/docs-settings";
import { SecretCopyButtons, SecretField } from "./components/records/SecretField";
import { StatusPill, TableDate } from "./components/bifrost/TableCells";
import { REVISION_EDIT_KINDS, REVISION_KINDS, REVISION_WORKFLOWS, RevisionHistory } from "./components/RevisionHistory";
import { CatalogToolbar } from "./components/CatalogToolbar";
import { DashboardPage } from "./pages/DashboardPage";
import { RackDeviceRedirect, RackPage, RacksPage } from "./pages/RacksPage";
import { RackPlacement } from "./components/racks/RackPlacement";
import { GlobalKindPage, GlobalPage } from "./pages/GlobalPages";
import { OrganizationsPage } from "./pages/OrganizationsPage";
import { SettingsRoutes } from "./pages/SettingsPage";
import { canPublishNativeDraft, documentMutationRefs, documentUpdatePayload, sourceSyncWarning } from "./lib/editing";
import { hasDocumentContent, looksLikeHtml } from "./lib/document-content";
import { attachmentLocation, attachmentWorkflowRefs, nativeAttachmentPath, safeAttachmentFileName, type NativeAttachmentParentType } from "./lib/attachment-upload";
import { draftContentWithoutPendingImages, pendingAttachmentRef, resolvePendingImageRefs } from "./lib/pending-images";
import { ExportRecoveryPanel } from "./components/ExportRecoveryPanel";
import { AssetFields, assetFieldDefaults, protectedAssetFieldNames, safeAssetFields, safeAssetTraits, validateAssetTraits, displayAssetValue, assetTagLabels } from "./components/AssetFields";
import { useDocsOrganizations } from "./components/layout/useDocsOrganizations";
import { SearchDialog, type CatalogSearchResult } from "./components/layout/SearchDialog";
import { OrgHomePage } from "./pages/OrgHomePage";
import { queryAllPages } from "./lib/table-query";
import { useTableInvalidation } from "./lib/table-realtime";
import { HealthCell, SiteHealthBoard, SiteHealthPanel } from "@/components/site/SiteHealth";
import { useSiteChecks, type SiteTypeKey } from "@/lib/siteHealth";
import { DocsUpgradeGate } from "./components/DocsUpgradeGate";

type MigrationMode = "proof" | "bulk" | "delta" | "reconcile";
type Viewer = { id?: string; organization_id?: string | null; is_superuser: boolean; roles: string[] };
type PreflightOrganization = { bifrost_organization_id: string; bifrost_organization_name: string; itglue_organization_name: string; merged_itglue_organizations?: { id: string; name: string }[] };
type MigrationPreflight = { organizations: PreflightOrganization[]; resource_types: string[]; count: number };
type MigrationRunSummary = { id: string; status: string; mode: string; started_at?: string | null; organization_count: number; resource_count: number; recovery_status?: string | null };
type MigrationStatus = { runs?: MigrationRunSummary[]; run: null | { id: string; status: string; mode: string; phase: string; started_at?: string | null; last_checkpoint_at?: string | null; last_error?: string | null }; counts: Record<string, number>; failures: Array<{ id: string; resource_type?: string; source_id?: string; error_message?: string }>; findings: Array<{ id: string; resource_type?: string; source_id?: string; detail?: string }> };

const PAGE_SIZE = 25;
const ADMIN_ROLE = "Bifrost Docs Administrator";
const EDITOR_ROLE = "Bifrost Docs Editor";
const PREFLIGHT_REF = "functions/migration.py::docs_migration_preflight";
const STATUS_REF = "functions/migration.py::docs_migration_status";
const START_REF = "functions/migration.py::docs_migration_start";
const RESUME_REF = "functions/migration.py::docs_migration_resume";
const RETRY_REF = "functions/migration.py::docs_migration_retry_failures";
const CANCEL_REF = "functions/migration.py::docs_migration_cancel";
const resourceLabels: Record<string, string> = { documents: "Documents", document_folders: "Document folders", configurations: "Configurations", configuration_types: "Configuration types", configuration_statuses: "Configuration statuses", locations: "Locations", passwords: "Password metadata", password_folders: "Password folders", flexible_asset_types: "Flexible asset types", flexible_assets: "Flexible assets" };
const attachmentParentTypes: Partial<Record<CatalogKind, NativeAttachmentParentType>> = { documents: "documents", locations: "locations", "flexible-assets": "flexible_assets" };

function errorText(error: unknown) { return error instanceof Error ? error.message : String(error); }
function isDenied(error: unknown) { return error instanceof TableAccessDeniedError || error instanceof FileAccessDeniedError || error instanceof FilePolicyError || /access denied|permission|\b403\b/i.test(errorText(error)); }
function asText(value: unknown, fallback = "—") { return typeof value === "string" && value.trim() ? value : fallback; }
function timeLabel(value: unknown) { if (typeof value !== "string" || !value) return "—"; const date = new Date(value); return Number.isNaN(date.valueOf()) ? value : new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }).format(date); }
function sourceUrl(row: Row) { return typeof row.source_url === "string" && /^https?:\/\//.test(row.source_url) ? row.source_url : null; }
function statusTone(status?: string): "neutral" | "success" | "warning" | "danger" | "info" { if (status === "completed") return "success"; if (["failed", "interrupted", "completed_with_errors"].includes(status ?? "")) return "danger"; if (["awaiting_mapping", "cancelling", "cancelled"].includes(status ?? "")) return "warning"; return ["running", "queued"].includes(status ?? "") ? "info" : "neutral"; }
function formatBytes(value: unknown) { if (typeof value !== "number" || value < 0) return "Size unavailable"; if (value < 1024) return `${value} B`; return value < 1024 ** 2 ? `${(value / 1024).toFixed(1)} KB` : `${(value / 1024 ** 2).toFixed(1)} MB`; }

function useCreationOrganization() {
  return useDocsOrganizations();
}
function CreationOrganizationField({ target }: { target: ReturnType<typeof useCreationOrganization> }) {
  if (target.mode.kind === "fixed") return <BfAlert tone="info" title="Bifrost organization">This record will be created in your current Bifrost organization.</BfAlert>;
  const options: BfComboboxOption[] = target.organizations.map((organization) => ({ value: organization.id, label: organization.name }));
  return <BfCombobox label="Bifrost organization" hint="Choose the Bifrost organization that should own this record." error={target.error || undefined} loading={target.loading} disabled={target.loading || Boolean(target.error)} options={options} value={target.organizationId} onValueChange={target.setOrganizationId} placeholder="Choose a Bifrost organization" emptyText="No Bifrost organizations are available to your account." />;
}

function useCatalogPage(entry: CatalogEntry, search: string, page: number, organizationId: string, sort: BfDataTableSort, refreshKey = 0, folderId: string | null = null, assetTypeId: string | null = null, showDisabled = false) {
  const [state, setState] = useState<{ rows: Row[]; total: number; loading: boolean; error: Error | null }>({ rows: [], total: 0, loading: true, error: null });
  const [tableId, setTableId] = useState<string | null>(null);
  const [tableScope, setTableScope] = useState("");
  const [realtimeRefresh, setRealtimeRefresh] = useState(0);
  const scope = `${entry.table}:${entry.kind}:${organizationId}`;
  useFreshOnRefresh(entry.table, refreshKey);
  const where = useMemo(() => {
    const base = catalogSearchWhere(entry, search) as Record<string, unknown> | undefined;
    const extra: Record<string, unknown> = { ...catalogEnabledWhere(entry.kind, showDisabled) };
    if (organizationId) extra.organization_id = organizationId;
    if (folderId) extra.folder_id = folderId;
    if (assetTypeId) extra.flexible_asset_type_id = assetTypeId;
    if (Object.keys(extra).length) return { ...(base ?? {}), ...extra };
    return base;
  }, [entry, search, organizationId, folderId, assetTypeId, showDisabled]);
  useEffect(() => {
    setTableId(null); setTableScope(""); setState({ rows: [], total: 0, loading: true, error: null });
  }, [scope]);
  useEffect(() => {
    let active = true;
    setState((current) => ({ ...current, loading: true, error: null }));
    const orderBy = sort.columnId === "name" ? "name" : "source_updated_at";
    tables.query(entry.table, { where, limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE, order_by: orderBy, order_dir: sort.direction === "ascending" ? "asc" : "desc" })
      .then((result) => { if (!active) return; setTableId(typeof result.table_id === "string" ? result.table_id : null); setTableScope(scope); const documents = Array.isArray(result.documents) ? result.documents : []; setState({ rows: documents.map((document: TableDocument) => flatten(document)).filter((row): row is Row => row !== null), total: Number(result.total) || 0, loading: false, error: null }); })
      .catch((error: unknown) => { if (active) { setTableId(null); setTableScope(""); setState({ rows: [], total: 0, loading: false, error: error instanceof Error ? error : new Error(String(error)) }); } });
    return () => { active = false; };
  }, [entry.table, page, refreshKey, realtimeRefresh, sort, where, scope]);
  useTableInvalidation(tableScope === scope ? tableId : null, organizationId || null, () => setRealtimeRefresh((value) => value + 1), () => { setTableId(null); setTableScope(""); setState({ rows: [], total: 0, loading: false, error: null }); });
  return state;
}

const SHARED_TYPES_TABLE = "docs-flexible-asset-types";
/** Lists where Archive is the bulk action and archived rows are hidden by default. */
const ARCHIVABLE_KINDS: CatalogKind[] = ["documents", "passwords", "domains", "ssl-certificates"];

function useNamedRecordOptions(table: string, organizationId: string, allowVisibleGlobal = false) {
  const enabled = Boolean(organizationId) || allowVisibleGlobal;
  const [state, setState] = useState<{ options: BfComboboxOption[]; loading: boolean; error: string }>({ options: [], loading: enabled, error: "" });
  const [tableId, setTableId] = useState<string | null>(null);
  const [tableScope, setTableScope] = useState("");
  const [refresh, setRefresh] = useState(0);
  const scope = `${table}:${organizationId}:${allowVisibleGlobal}`;
  useEffect(() => {
    setTableId(null); setTableScope("");
    setState({ options: [], loading: enabled, error: "" });
  }, [scope, enabled]);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    setState((current) => ({ ...current, loading: true, error: "" }));
    // Asset types are one shared library, not per-organization rows.
    queryAllPages(tables.query, table, { where: organizationId && table !== SHARED_TYPES_TABLE ? { organization_id: organizationId } : {}, order_by: "name", order_dir: "asc" }, { isCurrent: () => active, onTableResolved: (id) => { if (active) { setTableId(id); setTableScope(scope); } } }).then((documents) => {
      if (!active) return;
      const options = (documents ?? []).flatMap((document: TableDocument): BfComboboxOption[] => {
        const name = typeof document.data?.name === "string" ? document.data.name.trim() : "";
        return name ? [{ value: document.id, label: name }] : [];
      });
      setState({ options, loading: false, error: "" });
    }).catch((error: unknown) => { if (active) { setTableId(null); setTableScope(""); setState({ options: [], loading: false, error: errorText(error) }); } });
    return () => { active = false; };
  }, [table, organizationId, refresh, scope, enabled]);
  useTableInvalidation(tableScope === scope ? tableId : null, organizationId || null, () => setRefresh((value) => value + 1), () => { setTableId(null); setTableScope(""); setState({ options: [], loading: false, error: "" }); });
  return state;
}

function useDocumentFolderOptions(organizationId: string, allowVisibleGlobal = false) {
  return useNamedRecordOptions("docs-document-folders", organizationId, allowVisibleGlobal);
}

function DocumentFolderField({ organizationId, value, onValueChange, label = "Document folder", table = "docs-document-folders" }: { organizationId: string; value: string; onValueChange: (value: string) => void; label?: string; table?: "docs-document-folders" | "docs-password-folders" }) {
  const folders = useNamedRecordOptions(table, organizationId);
  const noun = table === "docs-password-folders" ? "password" : "document";
  return <BfCombobox label={label} hint={folders.error ? `Folders could not load: ${folders.error}` : "Leave blank for no folder."} options={folders.options} value={value} onValueChange={onValueChange} loading={folders.loading} disabled={Boolean(folders.error) || !organizationId} clearable placeholder="No folder" emptyText={`No ${noun} folders are available in this organization.`} />;
}

function useRelatedRows(table: string, where: Record<string, unknown>, refreshKey = 0, organizationId?: string) {
  const [state, setState] = useState<{ rows: Row[]; loading: boolean; error: Error | null }>({ rows: [], loading: true, error: null });
  const [tableId, setTableId] = useState<string | null>(null);
  const [tableScope, setTableScope] = useState("");
  const [realtimeRefresh, setRealtimeRefresh] = useState(0);
  const scopedWhere = organizationId ? { ...where, organization_id: organizationId } : where;
  const key = JSON.stringify(scopedWhere);
  const scope = `${table}:${key}`;
  useFreshOnRefresh(table, refreshKey);
  useEffect(() => { setTableId(null); setTableScope(""); setState({ rows: [], loading: true, error: null }); }, [scope]);
  useEffect(() => {
    let active = true;
    setState((current) => ({ ...current, loading: true, error: null }));
    queryAllPages(tables.query, table, { where: scopedWhere, order_by: "updated_at", order_dir: "desc" }, {
      pageSize: 100,
      isCurrent: () => active,
      onTableResolved: id => { if (active) { setTableId(id); setTableScope(scope); } },
    }).then(documents => {
      if (!active || documents === null) return;
      setState({ rows: documents.map(document => flatten(document)).filter((row): row is Row => row !== null), loading: false, error: null });
    }).catch((error: unknown) => {
      if (active) { setTableId(null); setTableScope(""); setState({ rows: [], loading: false, error: error instanceof Error ? error : new Error(String(error)) }); }
    });
    return () => { active = false; };
  }, [key, refreshKey, realtimeRefresh, table, scope]);
  const rowOrganizationId = typeof where.organization_id === "string" ? where.organization_id : null;
  useTableInvalidation(tableScope === scope ? tableId : null, organizationId || rowOrganizationId, () => setRealtimeRefresh((value) => value + 1), () => { setTableId(null); setTableScope(""); setState({ rows: [], loading: false, error: null }); });
  return state;
}

/** A date with a plain-language hint when it has passed or falls within 30 days. */
function ExpiryDate({ value }: { value: unknown }) {
  const day = dateOnly(value);
  if (!day) return <>—</>;
  const days = Math.round((Date.parse(`${day}T00:00:00Z`) - Date.now()) / 86_400_000);
  const tone = days < 0 ? "expired" : days <= 30 ? "soon" : "ok";
  const note = days < 0 ? "expired" : days <= 30 ? `in ${days} day${days === 1 ? "" : "s"}` : "";
  return <span className={`expiry-date expiry-date--${tone}`}>{day}{note ? <span className="expiry-date__note"> · {note}</span> : null}</span>;
}
function kindIcon(kind: CatalogKind) { return kind === "documents" ? FileText : kind === "passwords" ? KeyRound : kind === "locations" ? MapPin : kind === "domains" ? Globe : kind === "ssl-certificates" ? ShieldCheck : kind === "flexible-assets" || kind === "flexible-asset-types" ? Layers3 : FolderOpen; }

type EditValues = { name: string; content: string; folderId: string; hostname: string; serial: string; assetTag: string; manufacturer: string; model: string; ipAddress: string; macAddress: string; notes: string; type: string; status: string; address1: string; address2: string; city: string; region: string; postal: string; country: string; phone: string; traits: string; parentId: string; icon: string; fields: string; registrar: string; expiresOn: string; host: string; issuedBy: string; validUntil: string; warrantyExpiresAt: string };
function dateOnly(value: unknown): string { const text = typeof value === "string" ? value : ""; return /^\d{4}-\d{2}-\d{2}/.test(text) ? text.slice(0, 10) : ""; }
function initialValues(row: Row): EditValues {
  return { name: asText(row.name, ""), content: asText(row.content, ""), folderId: asText(row.folder_id, ""), hostname: asText(row.hostname, ""), serial: asText(row.serial_number, ""), assetTag: asText(row.asset_tag, ""), manufacturer: asText(row.manufacturer_name ?? row.manufacturer, ""), model: asText(row.model_name ?? row.model, ""), ipAddress: asText(row.ip_address ?? row.primary_ip, ""), macAddress: asText(row.mac_address, ""), notes: asText(row.notes, ""), type: asText(row.flexible_asset_type_id, ""), status: asText(row.configuration_status_name, ""), address1: asText(row.address_1, ""), address2: asText(row.address_2, ""), city: asText(row.city, ""), region: asText(row.region, ""), postal: asText(row.postal_code, ""), country: asText(row.country, ""), phone: asText(row.phone, ""), traits: row.traits && typeof row.traits === "object" ? JSON.stringify(row.traits, null, 2) : "", parentId: asText(row.parent_id, ""), icon: asText(row.icon, ""), fields: row.fields && typeof row.fields === "object" ? JSON.stringify(row.fields, null, 2) : "" , registrar: asText(row.registrar_name, ""), expiresOn: dateOnly(row.expires_on), host: asText(row.host, ""), issuedBy: asText(row.issued_by, ""), validUntil: dateOnly(row.valid_until), warrantyExpiresAt: dateOnly(row.warranty_expires_at) };
}
function editablePayload(entry: CatalogEntry, values: EditValues) {
  if (entry.kind === "documents") return documentUpdatePayload({ title: values.name, content: values.content, folderId: values.folderId });
  if (entry.kind === "locations") return { name: values.name.trim(), notes: values.notes.trim(), address_1: values.address1.trim(), address_2: values.address2.trim(), city: values.city.trim(), region: values.region.trim(), postal_code: values.postal.trim(), country: values.country.trim(), phone: values.phone.trim() };
  if (entry.kind === "domains") return { name: values.name.trim(), registrar_name: values.registrar.trim(), expires_on: values.expiresOn || null, notes: values.notes.trim() };
  if (entry.kind === "ssl-certificates") return { name: values.name.trim(), host: values.host.trim(), issued_by: values.issuedBy.trim(), valid_until: values.validUntil || null, notes: values.notes.trim() };
  if (entry.kind === "flexible-asset-types") return { name: values.name.trim(), icon: values.icon.trim(), fields: values.fields.trim() ? JSON.parse(values.fields) : [] };
  if (entry.kind === "flexible-assets") return { name: values.name.trim(), flexible_asset_type_id: values.type.trim(), traits: values.traits.trim() ? JSON.parse(values.traits) : {} };
  return { name: values.name.trim(), parent_id: values.parentId.trim() || null };
}
function FlexibleAssetEditor({ values, organizationId, onChange, onValidationChange }: { values: EditValues; organizationId: string; onChange: (changes: Partial<EditValues>) => void; onValidationChange?: (errors: Record<string, string>) => void }) {
  const types = useNamedRecordOptions("docs-flexible-asset-types", organizationId);
  const validType = types.options.some((option) => option.value === values.type);
  const [definitions, setDefinitions] = useState<unknown>([]);
  const [loading, setLoading] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  useEffect(() => {
    if (!values.type.trim() || types.loading || !validType) { setDefinitions([]); setLoading(false); return; }
    let active = true;
    setLoading(true);
    tables.get("docs-flexible-asset-types", values.type.trim()).then((document) => {
      if (active) setDefinitions(document?.data?.fields ?? []);
    }).catch(() => { if (active) setDefinitions([]); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [values.type, types.loading, validType]);
  const fields = useMemo(() => safeAssetFields(definitions), [definitions]);
  const traits = useMemo(() => {
    try { return values.traits.trim() ? JSON.parse(values.traits) as Record<string, unknown> : {}; } catch { return {}; }
  }, [values.traits]);
  const defaults = useMemo(() => assetFieldDefaults(definitions, traits), [definitions, traits]);
  useEffect(() => {
    const errors = validateAssetTraits(fields, defaults);
    if (types.loading || loading) errors.asset_type = "Wait for the asset type and field definitions to load.";
    else if (types.error || (values.type && !validType)) errors.asset_type = "Choose an available asset type in this organization.";
    onValidationChange?.(errors);
  }, [fields, defaults, onValidationChange, types.loading, types.error, loading, values.type, validType]);
  const setTrait = (key: string, value: unknown) => {
    const next = { ...defaults, [key]: value };
    setFieldErrors(validateAssetTraits(fields, next));
    onChange({ traits: JSON.stringify(safeAssetTraits(fields, next, definitions)) });
  };
  return <>
    <BfCombobox label="Asset type" options={types.options} value={values.type} onValueChange={(type) => onChange({ type, traits: "" })} loading={types.loading} disabled={!organizationId || Boolean(types.error)} error={types.error || (values.type && !types.loading && !validType ? "Choose an available asset type in this organization." : undefined)} placeholder="Choose an asset type" emptyText="No asset types are available in this organization." />
    {loading ? <p className="muted">Loading asset field definitions…</p> : fields.length ? <AssetFields organizationId={organizationId} fields={fields} values={defaults} errors={fieldErrors} onChange={setTrait} /> : values.type.trim() ? <BfAlert tone="warning" title="No editable field definitions">This asset type has no supported non-secret fields.</BfAlert> : null}
  </>;
}
function EditorFields({ entry, values, organizationId, documentId, restricted, onChange, onAssetValidationChange }: { entry: CatalogEntry; values: EditValues; organizationId: string; documentId?: string; restricted?: boolean; onChange: (changes: Partial<EditValues>) => void; onAssetValidationChange?: (errors: Record<string, string>) => void }) {
  const uploadImage = useImageUploader(organizationId, entry.kind === "documents" ? documentId : undefined, Boolean(restricted));
  const input = (label: string, key: keyof EditValues, hint?: string) => <BfTextField label={label} hint={hint} value={values[key]} onChange={(event) => onChange({ [key]: event.target.value })} />;
  const dateInput = (label: string, key: keyof EditValues) => <BfTextField type="date" label={label} value={values[key]} onChange={(event) => onChange({ [key]: event.target.value })} />;
  if (entry.kind === "documents") return <>{input("Title", "name")}<DocumentFolderField organizationId={organizationId} value={values.folderId} onValueChange={(folderId) => onChange({ folderId })} /><RichEditor label="Content" organizationId={organizationId} documentId={documentId} value={values.content} onChange={(content) => onChange({ content })} onImageUpload={documentId ? uploadImage : undefined} /></>;
  if (entry.kind === "locations") return <div className="editor-grid">{input("Name", "name")}{input("Address line 1", "address1")}{input("Address line 2", "address2")}{input("City", "city")}{input("Region", "region")}{input("Postal code", "postal")}{input("Country", "country")}{input("Phone", "phone")}<RichField label="Notes" organizationId={organizationId} value={values.notes} onChange={notes => onChange({ notes })} /></div>;
  if (entry.kind === "domains") return <div className="editor-grid">{input("Domain", "name")}{input("Registrar", "registrar")}{dateInput("Expires on", "expiresOn")}<RichField label="Notes" organizationId={organizationId} value={values.notes} onChange={notes => onChange({ notes })} /></div>;
  if (entry.kind === "ssl-certificates") return <div className="editor-grid">{input("Name", "name")}{input("Host", "host")}{input("Issued by", "issuedBy")}{dateInput("Valid until", "validUntil")}<RichField label="Notes" organizationId={organizationId} value={values.notes} onChange={notes => onChange({ notes })} /></div>;
  if (entry.kind === "flexible-assets") return <>{input("Name", "name")}<FlexibleAssetEditor values={values} organizationId={organizationId} onChange={onChange} onValidationChange={onAssetValidationChange} /></>;
  if (entry.kind === "flexible-asset-types") return <>{input("Name", "name")}{input("Icon", "icon")}<BfTextarea label="Field definitions (JSON)" value={values.fields} onChange={(event) => onChange({ fields: event.target.value })} /></>;
  return <>{input("Name", "name")}{input("Parent folder ID", "parentId", "Leave blank for a top-level folder.")}</>;
}
function DocumentEditMode({ row, onClose, onSaved }: { row: Row; onClose: () => void; onSaved: () => void }) {
  const organizationId = asText(row.organization_id, "");
  const initial = useMemo(() => ({ title: asText(row.name, ""), content: asText(row.content, ""), folderId: asText(row.folder_id, "") }), [row]);
  const [values, setValues] = useState(initial); const [error, setError] = useState(""); const [saving, setSaving] = useState(false);
  const updateDraft = useWorkflowMutation("functions/authoring.py::docs_update_draft");
  const updateDocument = useWorkflowMutation(documentMutationRefs.update);
  const [imageBusy, setImageBusy] = useState(false);
  const [htmlOpen, setHtmlOpen] = useState(false);
  const uploadImage = useImageUploader(organizationId, row.id, Boolean(row.restricted));
  const warning = sourceSyncWarning(row.source_system);
  const details = useDocumentDetails(row);
  const dirty = details.dirty || values.title !== initial.title || values.content !== initial.content || values.folderId !== initial.folderId;
  async function save() {
    if (!values.title.trim()) { setError("A title is required."); return; }
    if (!dirty) { onClose(); return; }
    setSaving(true); setError("");
    try {
      const payload = { ...details.payload, document_id: row.id, title: values.title.trim(), content: values.content, folder_id: values.folderId.trim() || null };
      if (String(row.source_system) === "bifrost" && String(row.status) === "draft") await updateDraft.mutate(payload); else await updateDocument.mutate(payload);
      onSaved(); onClose();
    } catch (saveError) { setError(isDenied(saveError) ? "Your Bifrost role cannot edit this document." : errorText(saveError)); setSaving(false); }
  }
  return <DocumentEditorShell htmlOpen={htmlOpen} imageBusy={imageBusy} heading="Editing" title={values.title} onTitleChange={title => setValues(current => ({ ...current, title }))} dirty={dirty} saving={saving} saveLabel="Save" onSave={() => void save()} onCancel={onClose}
    notices={<>{warning && <BfAlert tone="warning" title="Synced from IT Glue">{warning}</BfAlert>}{error && <BfAlert tone="danger" title="Could not save">{error}</BfAlert>}</>}
    properties={<><DocumentFolderField organizationId={organizationId} value={values.folderId} onValueChange={folderId => setValues(current => ({ ...current, folderId }))} label="Folder" />{details.editor}</>}
    editor={<RichEditor documentId={row.id} authoredHtml={row.source_system === "bifrost"} onHtmlOpenChange={setHtmlOpen} onImageBusyChange={setImageBusy} label="Document content" organizationId={organizationId} value={values.content} onChange={content => setValues(current => ({ ...current, content }))} onImageUpload={uploadImage} />} />;
}
function RecordEditor({ entry, row, onClose, onSaved }: { entry: CatalogEntry; row: Row; onClose: () => void; onSaved: () => void }) {
  const [values, setValues] = useState(() => initialValues(row)); const [error, setError] = useState(""); const [assetErrors, setAssetErrors] = useState<Record<string, string>>({}); const [saving, setSaving] = useState(false);
  const updateDraft = useWorkflowMutation("functions/authoring.py::docs_update_draft");
  const updateDocument = useWorkflowMutation(documentMutationRefs.update);
  const updateRecord = useWorkflowMutation(REVISION_WORKFLOWS.update);
  const warning = sourceSyncWarning(row.source_system);
  async function save() {
    if (!values.name.trim()) { setError("A name is required."); return; }
    if (entry.kind === "flexible-assets" && !values.type.trim()) { setError("A flexible asset type is required."); return; }
    if (entry.kind === "flexible-assets" && Object.keys(assetErrors).length) { setError("Complete the required asset fields before saving."); return; }
    setSaving(true); setError("");
    try { if (entry.kind === "documents" && String(row.source_system) === "bifrost" && String(row.status) === "draft") await updateDraft.mutate({ document_id: row.id, title: values.name, content: values.content, folder_id: values.folderId.trim() || null }); else if (entry.kind === "documents") await updateDocument.mutate({ document_id: row.id, title: values.name, content: values.content, folder_id: values.folderId.trim() || null }); else if (REVISION_EDIT_KINDS.has(entry.kind)) await updateRecord.mutate({ kind: entry.kind, record_id: row.id, values: editablePayload(entry, values) }); else await tables.update(entry.table, row.id, editablePayload(entry, values)); onSaved(); onClose(); } catch (saveError) { setError(isDenied(saveError) ? "Your Bifrost role cannot edit this record." : errorText(saveError)); } finally { setSaving(false); }
  }
  return <BfDialog drawer open onOpenChange={(open) => { if (!open && !saving) onClose(); }} title={`Edit ${lowerLabel(entry.singular)}`} description={asText(row.name, "")} footer={<><BfButton variant="secondary" disabled={saving} onClick={onClose}>Cancel</BfButton><BfButton disabled={saving} icon={saving ? <Loader2 className="spin" size={15} /> : <CheckCircle2 size={15} />} onClick={save}>{saving ? "Saving" : "Save changes"}</BfButton></>}><div className="editor-form">{warning && <BfAlert tone="warning" title="Source-mapped record">{warning}</BfAlert>}<EditorFields entry={entry} values={values} organizationId={asText(row.organization_id, "")} documentId={row.id} restricted={Boolean(row.restricted)} onChange={(changes) => setValues((current) => ({ ...current, ...changes }))} onAssetValidationChange={setAssetErrors} />{error && <BfAlert tone="danger" title="Could not save">{error}</BfAlert>}</div></BfDialog>;
}
function CreateRecordDialog({ entry, initialAssetTypeId = "", onClose, onCreated }: { entry: CatalogEntry; initialAssetTypeId?: string; onClose: () => void; onCreated: (id: string) => void }) {
  const target = useCreationOrganization(); const { orgId: scopedCreationOrg } = useParams<{ orgId: string }>(); const creationOrganizationId = scopedCreationOrg || target.organizationId; const [values, setValues] = useState<EditValues>(() => ({ ...initialValues({ id: "" }), type: initialAssetTypeId })); const [error, setError] = useState(""); const [assetErrors, setAssetErrors] = useState<Record<string, string>>({}); const [saving, setSaving] = useState(false);
  const createRecord = useWorkflowMutation<{ record_id: string }>("functions/record_writes.py::docs_create_record");
  const [requestId] = useState(() => crypto.randomUUID());
  async function create() {
    if (!values.name.trim()) { setError("A name is required."); return; }
    if (entry.kind === "flexible-assets" && !values.type.trim()) { setError("A flexible asset type is required."); return; }
    if (entry.kind === "flexible-assets" && Object.keys(assetErrors).length) { setError("Complete the required asset fields before creating the record."); return; }
    if (!creationOrganizationId) { setError("Choose a Bifrost organization for this record."); return; }
    setSaving(true); setError("");
    try {
      if (entry.kind === "flexible-assets") {
        const result = await createRecord.mutate({
          kind: entry.kind, organization_id: creationOrganizationId, request_id: requestId,
          values: editablePayload(entry, values),
        });
        if (!result?.record_id) throw new Error("Record creation was not confirmed. Retry to check its status.");
        onCreated(result.record_id);
        return;
      }
      const record = await tables.insert(entry.table, { organization_id: creationOrganizationId, source_system: "bifrost", source_id: crypto.randomUUID(), source_updated_at: new Date().toISOString(), archived: false, restricted: false, ...editablePayload(entry, values) });
      onCreated(record.id);
    } catch (createError) { setError(isDenied(createError) ? "Your Bifrost role cannot create this record type." : errorText(createError)); } finally { setSaving(false); }
  }
  return <BfDialog drawer open onOpenChange={(open) => { if (!open && !saving) onClose(); }} title={`New ${lowerLabel(entry.singular)}`} description={target.selected?.name ? `Adds it to ${target.selected.name}. Attachments and related items can be added after it is created.` : "Choose the organization that should own it."} footer={<><BfButton variant="secondary" disabled={saving} onClick={onClose}>Cancel</BfButton><BfButton disabled={saving || !creationOrganizationId} icon={saving ? <Loader2 className="spin" size={15} /> : <Plus size={15} />} onClick={create}>{saving ? "Creating…" : `Create ${lowerLabel(entry.singular)}`}</BfButton></>}><div className="editor-form">{!scopedCreationOrg && <CreationOrganizationField target={target} />}<EditorFields entry={entry} values={values} organizationId={creationOrganizationId} onChange={(changes) => setValues((current) => ({ ...current, ...changes }))} onAssetValidationChange={setAssetErrors} />{error && <BfAlert tone="danger" title="Could not create">{error}</BfAlert>}</div></BfDialog>;
}
function NewDocument() {
  const details = useDocumentDetails();
  const target = useCreationOrganization();
  const { orgId } = useParams<{ orgId: string }>();
  // An org-scoped route is authoritative; the shared selection can briefly reset during a session refresh.
  const draftOrganizationId = orgId ? decodeURIComponent(orgId) : target.organizationId;
  const navigate = useNavigate();
  const create = useWorkflowMutation<{ document_id: string; restricted?: boolean }>("functions/authoring.py::docs_create_draft");
  const updateDraft = useWorkflowMutation("functions/authoring.py::docs_update_draft");
  const ensureGrant = useWorkflowMutation(attachmentWorkflowRefs.ensureGrant);
  const registerAttachment = useWorkflowMutation(attachmentWorkflowRefs.register);
  const deleteAttachment = useWorkflowMutation(attachmentWorkflowRefs.delete);
  const [imageBusy, setImageBusy] = useState(false);
  const [htmlOpen, setHtmlOpen] = useState(false);
  const pendingImages = useRef(new Map<string, File>());
  const [searchParams] = useSearchParams();
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [folderId, setFolderId] = useState(() => searchParams.get("folder") ?? "");
  const [error, setError] = useState("");

  async function stageImage(file: File) {
    const reference = pendingAttachmentRef(crypto.randomUUID());
    pendingImages.current.set(reference, file);
    return reference;
  }
  async function uploadStagedImage(documentId: string, pendingReference: string, file: File, restricted: boolean) {
    const attachmentId = pendingReference.slice("bifrost-pending:".length);
    const fileName = safeAttachmentFileName(file.name);
    // The server decides restriction (inherited from the folder); never guess it client-side.
    const location = attachmentLocation(restricted);
    const path = nativeAttachmentPath(draftOrganizationId, documentId, attachmentId, fileName);
    let uploaded = false;
    try {
      await ensureGrant.mutate({ organization_id: draftOrganizationId });
      await files.upload(path, file, { location, scope: draftOrganizationId, contentType: file.type || "application/octet-stream" });
      uploaded = true;
      await registerAttachment.mutate({ parent_document_id: documentId, storage_path: path, file_name: fileName, content_type: file.type || "application/octet-stream", size_bytes: file.size });
    } catch (uploadError) {
      if (uploaded) await files.delete(path, { location, scope: draftOrganizationId }).catch(() => undefined);
      throw uploadError;
    }
    return { attachmentId, reference: `bifrost-attachment:${attachmentId}` };
  }
  async function saveDraft() {
    if (!title.trim() || !content.trim()) { setError("A title and content are required."); return; }
    if (!draftOrganizationId) { setError("Choose a Bifrost organization for this draft."); return; }
    setError("");
    let documentId = "";
    const uploadedAttachmentIds: string[] = [];
    try {
      const result = await create.mutate({ ...details.payload, organization_id: draftOrganizationId, title, content: draftContentWithoutPendingImages(content), folder_id: folderId.trim() || null });
      documentId = result.document_id;
      const resolvedReferences = new Map<string, string>();
      for (const [pendingReference, file] of pendingImages.current) {
        const upload = await uploadStagedImage(documentId, pendingReference, file, result.restricted !== false);
        uploadedAttachmentIds.push(upload.attachmentId);
        resolvedReferences.set(pendingReference, upload.reference);
      }
      if (resolvedReferences.size) await updateDraft.mutate({ document_id: documentId, title, content: resolvePendingImageRefs(content, resolvedReferences) });
      pendingImages.current.clear();
      navigate(recordPath("documents", documentId, orgId ?? draftOrganizationId), { replace: true });
    } catch (createError) {
      await Promise.all(uploadedAttachmentIds.map((attachmentId) => deleteAttachment.mutate({ attachment_id: attachmentId }).catch(() => undefined)));
      setError(documentId ? "The draft was created without its staged images. Open it to continue editing, then try those images again." : errorText(createError));
    }
  }
  const creating = create.loading || updateDraft.loading || ensureGrant.loading || registerAttachment.loading;
  const dirty = details.dirty || Boolean(title.trim() || hasDocumentContent(content) || folderId !== (searchParams.get("folder") ?? ""));
  return <DocumentEditorShell htmlOpen={htmlOpen} imageBusy={imageBusy} heading="New draft" title={title} onTitleChange={setTitle} dirty={dirty} saving={creating} saveLabel="Create draft" onSave={() => void saveDraft()} onCancel={() => { const destination = catalogPath("documents", orgId ?? draftOrganizationId); navigate(folderId ? `${destination}${destination.includes("?") ? "&" : "?"}folder=${encodeURIComponent(folderId)}` : destination); }}
    notices={<>{!orgId && <CreationOrganizationField target={target} />}<p className="wiki-editor__note">Drafts stay inside {target.selected?.name || "the selected organization"} until a Bifrost Docs Administrator publishes them.</p>{error && <BfAlert tone="danger" title="Could not create draft">{error}</BfAlert>}</>}
    properties={<><DocumentFolderField organizationId={draftOrganizationId} value={folderId} onValueChange={setFolderId} label="Folder" />{details.editor}</>}
    editor={<RichEditor authoredHtml onHtmlOpenChange={setHtmlOpen} onImageBusyChange={setImageBusy} label="Document content" value={content} onChange={setContent} onImageUpload={stageImage} organizationId={draftOrganizationId} placeholder="Start writing, or paste from Word…" />} />;
}

type BulkArchiveResult = {
  archived_document_ids?: string[];
  restored_document_ids?: string[];
  already_archived_document_ids?: string[];
  already_active_document_ids?: string[];
  pending_index_cleanup_document_ids?: string[];
};

function catalogPath(kind: CatalogKind, organizationId = "") {
  const base = organizationId ? `/org/${encodeURIComponent(organizationId)}/browse` : "/browse";
  return `${base}?type=${encodeURIComponent(kind)}`;
}
function useTaxonomyFilterOptions(organizationId: string, table: string) {
  const [options, setOptions] = useState<Array<{ label: string; value: string }>>([]);
  const [tableId, setTableId] = useState<string | null>(null);
  const [tableScope, setTableScope] = useState("");
  const [refresh, setRefresh] = useState(0);
  const scope = `${table}:${organizationId}`;
  useEffect(() => {
    setTableId(null); setTableScope(""); setOptions([]);
  }, [scope]);
  useEffect(() => {
    if (!organizationId) return;
    let active = true;
    queryAllPages(tables.query, table, { where: { organization_id: organizationId }, order_by: "name", order_dir: "asc" }, { isCurrent: () => active, onTableResolved: (id) => { if (active) { setTableId(id); setTableScope(scope); } } }).then((documents) => {
      if (!active) return;
      setOptions((documents ?? []).flatMap((document: TableDocument) => {
        const name = typeof document.data?.name === "string" ? document.data.name.trim() : "";
        return name && document.data?.active !== false ? [{ label: name, value: name }] : [];
      }));
    }).catch(() => { if (active) { setTableId(null); setTableScope(""); setOptions([]); } });
    return () => { active = false; };
  }, [organizationId, table, refresh, scope]);
  useTableInvalidation(tableScope === scope ? tableId : null, organizationId || null, () => setRefresh((value) => value + 1), () => { setTableId(null); setTableScope(""); setOptions([]); });
  return options;
}
/**
 * One workspace for every documents route, so opening a document keeps the
 * folder tree, its scroll position and the document index mounted.
 */
/** Where a record came from; imported records open their IT Glue page in a new tab while links are enabled. */
function SourceBadge({ row, href }: { row: Row; href: string | null }) {
  if (String(row.source_system) === "bifrost") return <span className="wiki-doc__source" title="Created in Bifrost Docs"><PenLine aria-hidden="true" />Bifrost</span>;
  if (typeof row.source_system === "string" && row.source_system && row.source_system !== "itglue") {
    const source = row.source_system === "ninjaone" ? "NinjaOne" : row.source_system;
    return <span className="wiki-doc__source" title={`Synced from ${source}`}><Cloud aria-hidden="true" />{source}</span>;
  }
  if (!href) return <span className="wiki-doc__source" title="Imported from IT Glue"><Cloud aria-hidden="true" />IT Glue</span>;
  return <a className="wiki-doc__source wiki-doc__source--link" href={href} target="_blank" rel="noopener noreferrer" title="Open in IT Glue (new tab). A later change in IT Glue replaces local edits."><Cloud aria-hidden="true" />IT Glue<ExternalLink className="wiki-doc__source-external" aria-hidden="true" /><span className="sr-only"> (opens in a new tab)</span></a>;
}

function DocumentsLayout({ canWrite, isAdmin }: { canWrite: boolean; isAdmin: boolean }) {
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  const { orgId } = useParams<{ orgId: string }>();
  const listing = /^\/org\/[^/]+\/documents\/?$/.test(pathname);
  const folder = listing ? new URLSearchParams(search).get("folder") : null;
  function chooseFolder(folderId: string | null) {
    const next = new URLSearchParams(listing ? search : "");
    if (folderId) next.set("folder", folderId); else next.delete("folder");
    next.delete("page");
    const query = next.toString();
    navigate(`/org/${encodeURIComponent(orgId ?? "")}/documents${query ? `?${query}` : ""}`);
  }
  return <DocumentWorkspace isAdmin={isAdmin} canWrite={canWrite} selectedFolderId={folder} onSelect={orgId ? chooseFolder : undefined}><Outlet /></DocumentWorkspace>;
}

/**
 * The all-organizations lists are the same list page without an organization scope, so
 * they get the same columns, copy buttons, filters and bulk actions.
 */
function GlobalCatalogRoute({ canWrite, isAdmin }: { canWrite: boolean; isAdmin: boolean }) {
  const { kind, typeId } = useParams<{ kind: string; typeId?: string }>();
  const [params] = useSearchParams();
  const mapped = typeId || kind === "assets" ? "flexible-assets" : kind ?? "";
  if (mapped === "configurations") return <Navigate replace to={`/global/assets/${CONFIGURATION_ASSET_TYPE_ID}`} />;
  if (!isCatalogKind(mapped) || ["document-folders", "password-folders", "flexible-asset-types"].includes(mapped)) return <GlobalKindPage />;
  return <BrowseCatalog key={`${mapped}:${typeId ?? ""}`} canWrite={canWrite} isAdmin={isAdmin} forcedKind={mapped as CatalogKind} forcedAssetTypeId={typeId} />;
}

function BrowseCatalog({ canWrite, isAdmin, forcedKind, forcedAssetTypeId, withinWorkspace = false }: { canWrite: boolean; isAdmin: boolean; forcedKind?: CatalogKind; forcedAssetTypeId?: string; withinWorkspace?: boolean }) {
  const [params, setParams] = useSearchParams();
  const { organizationId, viewerId, organizations } = useDocsOrganizations();
  const openRecord = useRecordDrawer();
  const baseHref = useHref("/").replace(/\/$/, "");
  const { orgId: routeOrganizationId, typeId: routeAssetTypeId } = useParams<{ orgId: string; typeId: string }>();
  const scopedOrganizationId = routeOrganizationId ?? organizationId;
  const isScopedRoute = Boolean(routeOrganizationId);
  const selected = forcedKind ?? (isCatalogKind(params.get("type")) ? params.get("type") : "documents");
  const kind = selected as CatalogKind;
  const entry = catalogEntry(kind);
  const search = params.get("q") ?? "";
  const page = Math.max(1, Number(params.get("page")) || 1);
  const folder = kind === "documents" ? params.get("folder") : null;
  const [catalogRefreshKey, setCatalogRefreshKey] = useState(0);
  const [catalogSort, setCatalogSort] = useState<BfDataTableSort>({ columnId: "updated", direction: "descending" });
  const assetType = kind === "flexible-assets" ? forcedAssetTypeId ?? routeAssetTypeId ?? params.get("assetType") : null;
  const siteTypeKey: SiteTypeKey | null = kind === "domains" || kind === "ssl-certificates" ? kind : null;
  const siteView = siteTypeKey && params.get("view") !== "table" ? "overview" : "table";
  const siteChecks = useSiteChecks(siteTypeKey && siteView === "table" ? siteTypeKey : null, scopedOrganizationId ?? "");
  const siteChecksById = useMemo(() => new Map(siteChecks.data.map((check) => [check.id, check])), [siteChecks.data]);
  const organizationNames = useMemo(() => new Map(organizations.map((organization) => [organization.id, organization.name])), [organizations]);
  const setSiteView = (view: "overview" | "table") => { const value = new URLSearchParams(params); if (view === "table") value.set("view", "table"); else value.delete("view"); setParams(value, { replace: true }); };
  const supportsEnabledState = ["locations", "flexible-assets"].includes(kind);
  const supportsVisibilityFilter = supportsEnabledState || ARCHIVABLE_KINDS.includes(kind);
  const showDisabled = supportsVisibilityFilter && ["1", "true"].includes(params.get("showDisabled") ?? "");
  const compactList = useMediaQuery("(max-width: 700px)");
  const data = useCatalogPage(entry, search, page, kind === "flexible-asset-types" ? "" : scopedOrganizationId, catalogSort, catalogRefreshKey, folder, assetType, showDisabled);
  const navigate = useNavigate();
  const [createOpen, setCreateOpen] = useState(false);
  const [selectedDocumentIds, setSelectedDocumentIds] = useState<string[]>([]);
  const [bulkArchiveOpen, setBulkArchiveOpen] = useState(false);
  const [bulkArchiveTarget, setBulkArchiveTarget] = useState(true);
  const [bulkArchiveError, setBulkArchiveError] = useState("");
  const [bulkArchiveNotice, setBulkArchiveNotice] = useState("");
  const [bulkArchiving, setBulkArchiving] = useState(false);
  const [bulkToggleOpen, setBulkToggleOpen] = useState(false);
  const [bulkToggleEnabled, setBulkToggleEnabled] = useState(true);
  const [bulkToggleError, setBulkToggleError] = useState("");
  const [bulkToggleNotice, setBulkToggleNotice] = useState("");
  const [bulkToggling, setBulkToggling] = useState(false);
  const [bulkMoveOpen, setBulkMoveOpen] = useState(false);
  const [bulkMoveFolderId, setBulkMoveFolderId] = useState("");
  const [bulkMoveError, setBulkMoveError] = useState("");
  const [bulkMoveNotice, setBulkMoveNotice] = useState("");
  const [bulkMoving, setBulkMoving] = useState(false);
  const bulkUpdateRecord = useWorkflowMutation(REVISION_WORKFLOWS.update);
  const bulkArchive = useWorkflowMutation<BulkArchiveResult>(documentMutationRefs.bulkArchive);
  const setPasswordArchived = useWorkflowMutation("functions/revisions.py::docs_set_password_archived");
  const updateDocument = useWorkflowMutation(documentMutationRefs.update);
  const updateDraft = useWorkflowMutation("functions/authoring.py::docs_update_draft");

  const documentFolders = useDocumentFolderOptions(kind === "documents" ? scopedOrganizationId : "", kind === "documents" && !scopedOrganizationId);
  const documentFolderNames = useMemo(() => Object.fromEntries(documentFolders.options.map((folder) => [folder.value, folder.label])), [documentFolders.options]);
  const change = (next: Partial<{ type: CatalogKind; q: string; page: number; folder: string | null; assetType: string | null; showDisabled: boolean }>) => {
    const value = new URLSearchParams(params); const nextType = next.type ?? kind; const nextQuery = next.q ?? search; const nextPage = next.page ?? page;
    value.set("type", nextType); if (nextQuery.trim()) value.set("q", nextQuery); else value.delete("q"); if (nextPage > 1) value.set("page", String(nextPage)); else value.delete("page");
    if (next.type && next.type !== "documents") value.delete("folder");
    if (next.type && next.type !== "flexible-assets") value.delete("assetType");
    if (next.assetType !== undefined) { if (next.assetType) value.set("assetType", next.assetType); else value.delete("assetType"); }
    if (next.folder !== undefined) { if (next.folder) value.set("folder", next.folder); else value.delete("folder"); }
    if (next.type && next.type !== kind) value.delete("showDisabled");
    if (next.showDisabled !== undefined) { if (next.showDisabled) value.set("showDisabled", "1"); else value.delete("showDisabled"); }
    setParams(value, { replace: true });
  };
  const [assetTypeNames, setAssetTypeNames] = useState<Record<string, string>>({});
  const [assetFields, setAssetFields] = useState<ReturnType<typeof safeAssetFields>>([]);
  const [assetTypeNamesTableId, setAssetTypeNamesTableId] = useState<string | null>(null);
  const [assetFieldsTableId, setAssetFieldsTableId] = useState<string | null>(null);
  const [assetTypeNamesTableScope, setAssetTypeNamesTableScope] = useState("");
  const [assetFieldsTableScope, setAssetFieldsTableScope] = useState("");
  const [assetTypeNamesRefresh, setAssetTypeNamesRefresh] = useState(0);
  const [assetFieldsRefresh, setAssetFieldsRefresh] = useState(0);
  useEffect(() => {
    const scope = `asset-types:${scopedOrganizationId}`;
    if (kind !== "flexible-assets") { setAssetTypeNames({}); setAssetTypeNamesTableId(null); setAssetTypeNamesTableScope(""); return; }
    let active = true;
    if (assetTypeNamesTableScope && assetTypeNamesTableScope !== scope) { setAssetTypeNames({}); setAssetTypeNamesTableId(null); setAssetTypeNamesTableScope(""); }
    queryAllPages(tables.query, "docs-flexible-asset-types", { order_by: "name", order_dir: "asc" }, { isCurrent: () => active, onTableResolved: (id) => { if (active) { setAssetTypeNamesTableId(id); setAssetTypeNamesTableScope(scope); } } }).then((documents) => {
      if (!active) return;
      const map: Record<string, string> = {};
      for (const doc of documents ?? []) {
        if (typeof doc.data?.name === "string" && doc.data.name) map[doc.id] = doc.data.name;
      }
      setAssetTypeNames((current) => (JSON.stringify(current) === JSON.stringify(map) ? current : map));
    }).catch(() => { if (active) { setAssetTypeNames({}); setAssetTypeNamesTableId(null); setAssetTypeNamesTableScope(""); } });
    return () => { active = false; };
  }, [kind, scopedOrganizationId, assetTypeNamesRefresh]);
  useEffect(() => {
    const scope = `asset-fields:${scopedOrganizationId}:${assetType ?? ""}`;
    if (kind !== "flexible-assets" || !assetType) { setAssetFields([]); setAssetFieldsTableId(null); setAssetFieldsTableScope(""); return; }
    let active = true;
    if (assetFieldsTableScope && assetFieldsTableScope !== scope) { setAssetFields([]); setAssetFieldsTableId(null); setAssetFieldsTableScope(""); }
    tables.get("docs-flexible-asset-types", assetType, scopedOrganizationId || undefined).then((document) => {
      if (active) { setAssetFieldsTableId(typeof document?.table_id === "string" ? document.table_id : null); setAssetFieldsTableScope(scope); setAssetFields(safeAssetFields(document?.data?.fields)); }
    }).catch(() => { if (active) { setAssetFields([]); setAssetFieldsTableId(null); setAssetFieldsTableScope(""); } });
    return () => { active = false; };
  }, [assetType, kind, scopedOrganizationId, assetFieldsRefresh]);
  const assetTypeNamesScope = `asset-types:${scopedOrganizationId}`;
  const assetFieldsScope = `asset-fields:${scopedOrganizationId}:${assetType ?? ""}`;
  useTableInvalidation(kind === "flexible-assets" && assetTypeNamesTableScope === assetTypeNamesScope ? assetTypeNamesTableId : null, scopedOrganizationId || null, () => setAssetTypeNamesRefresh((value) => value + 1), () => { setAssetTypeNames({}); setAssetTypeNamesTableId(null); setAssetTypeNamesTableScope(""); });
  useTableInvalidation(kind === "flexible-assets" && assetType && assetFieldsTableScope === assetFieldsScope ? assetFieldsTableId : null, scopedOrganizationId || null, () => setAssetFieldsRefresh((value) => value + 1), () => { setAssetFields([]); setAssetFieldsTableId(null); setAssetFieldsTableScope(""); });
  const columns: BfDataColumn<Row>[] = useMemo(() => {
    const supportsEnabledState = ["locations", "flexible-assets"].includes(kind);
    const documentFolderLabel = (row: Row) => !row.folder_id ? "Unfiled" : documentFolderNames[String(row.folder_id)] ?? (documentFolders.loading ? "Loading folder…" : "Folder unavailable");
    const shared: BfDataColumn<Row>[] = [{ id: "name", header: supportsEnabledState || kind === "passwords" ? "Name" : entry.singular, accessor: (row) => kind === "documents" ? <span className="doc-row"><FileText className="doc-row__icon" aria-hidden="true" /><span className="doc-row__text"><span className="doc-row__title">{asText(row.name, "Untitled document")}</span><span className="doc-row__meta">{[folder ? null : documentFolderLabel(row), relativeTime(row.source_updated_at ?? row.updated_at)?.label].filter(Boolean).join(" · ")}</span></span>{row.restricted ? <Lock className="doc-row__lock" aria-label="Restricted: visible to Docs administrators only"><title>Restricted: visible to Docs administrators only</title></Lock> : null}{row.archived ? <BfChip tone="warning">Archived</BfChip> : null}</span> : supportsEnabledState && row.is_enabled === false ? <span className="inline-flex items-center gap-2 opacity-60"><span className="line-through">{asText(row.name)}</span><BfChip tone="warning">Disabled</BfChip></span> : asText(row.name), sortable: true, sortValue: (row) => asText(row.name, "") }];
    // Across organizations, say whose record each row is (BfDataTable puts this column first).
    if (!scopedOrganizationId) shared.push({ id: "organization", header: "Organization", accessor: (row) => organizationNames.get(String(row.organization_id ?? "")) ?? "Unknown organization", width: "20%" });
    if (kind === "documents" && compactList) return shared;
    if (kind === "documents" && !folder) shared.push({ id: "folder", header: "Folder", accessor: documentFolderLabel, width: "24%" });
    if (kind === "passwords") shared[0].width = scopedOrganizationId ? "36%" : "30%";
    if (kind === "passwords") shared[0].trailing = (row) => <SecretCopyButtons passwordId={row.id} username={asText(row.username, "") || undefined} url={asText(row.url, "") || undefined} hasPassword={Boolean(row.has_password || row.secret_ciphertext)} hasTotp={Boolean(row.has_totp)} />;
    if (kind === "passwords") shared.push({ id: "username", header: "Username", accessor: (row) => asText(row.username), className: "bds-cell-mono", width: "22%" }, { id: "category", header: "Category", accessor: (row) => asText(row.category_name), width: "18%" });
    if (kind === "locations") shared.push({ id: "address", header: "Address", accessor: (row) => [asText(row.address_1, ""), asText(row.city, ""), asText(row.region, ""), asText(row.postal_code, "")].filter(Boolean).join(", ") || "—", width: "25%" }, { id: "notes", header: "Notes", accessor: (row) => asText(row.notes).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").slice(0, 100), width: "20%" });
    if (kind === "domains") shared.push({ id: "registrar", header: "Registrar", accessor: (row) => asText(row.registrar_name), width: "25%" }, { id: "expires_on", header: "Expires", accessor: (row) => <ExpiryDate value={row.expires_on} />, sortValue: (row) => String(row.expires_on ?? ""), width: "18%" });
    if (kind === "ssl-certificates") shared.push({ id: "host", header: "Host", accessor: (row) => asText(row.host), className: "bds-cell-mono", width: "24%" }, { id: "issued_by", header: "Issued by", accessor: (row) => asText(row.issued_by), width: "20%" }, { id: "valid_until", header: "Valid until", accessor: (row) => <ExpiryDate value={row.valid_until} />, sortValue: (row) => String(row.valid_until ?? ""), width: "16%" });
    if (kind === "domains" || kind === "ssl-certificates") shared.push({ id: "health", header: "Live health", accessor: (row) => <HealthCell check={siteChecksById.get(row.id)} />, width: "26%" });
    if (kind === "flexible-assets") {
      shared[0].width = "23%";
      if (!assetType) shared.push({ id: "type", header: "Asset type", accessor: (row) => assetTypeNames[String(row.flexible_asset_type_id ?? "")] ?? asText(row.flexible_asset_type_id), width: "20%" });
      for (const field of assetFields.filter((field) => field.showInList)) {
        shared.push({ id: `trait-${field.key}`, header: field.name, accessor: (row) => {
          const value = (row.traits as Record<string, unknown> | undefined)?.[field.key];
          return field.type === "relationship" ? <RecordChip value={value} target={field.options[0]?.value} organizationId={String(row.organization_id ?? "")} /> : displayAssetValue(field, value);
        }, width: "18%" });
      }
    }
    if (entry.folder) shared.push({ id: "parent", header: "Parent folder", accessor: (row) => <FolderReference key={`${viewerId}:${entry.kind}:${row.parent_id}:${row.organization_id}`} kind={entry.kind === "password-folders" ? "password-folders" : "document-folders"} folderId={row.parent_id} organizationId={row.organization_id} emptyLabel="Top-level folder" />, width: "28%" });
    shared.push({ id: "updated", header: "Updated", accessor: (row) => <TableDate value={row.source_updated_at ?? row.updated_at} />, sortable: true, sortValue: (row) => asText(row.source_updated_at ?? row.updated_at, ""), width: "18%" });
    return shared;
  }, [entry.folder, entry.singular, kind, assetTypeNames, assetFields, documentFolderNames, documentFolders.loading, viewerId, compactList, folder, siteChecksById, scopedOrganizationId, organizationNames]);
  const canBulkArchive = canWrite && ARCHIVABLE_KINDS.includes(kind);
  // Folders belong to one organization, so moving needs an organization scope.
  const canBulkMove = canWrite && kind === "documents" && Boolean(scopedOrganizationId);
  const canBulkToggle = canWrite && ["locations", "flexible-assets"].includes(kind);
  const canSelectRows = canBulkArchive || canBulkMove || canBulkToggle;
  const selectedRows = useMemo(() => data.rows.filter((row) => selectedDocumentIds.includes(row.id)), [data.rows, selectedDocumentIds]);
  const selectionSourceWarning = selectedRows.some((row) => String(row.source_system).toLowerCase() === "itglue");
  useEffect(() => { setSelectedDocumentIds([]); setBulkArchiveOpen(false); setBulkArchiveError(""); setBulkMoveOpen(false); setBulkMoveError(""); setBulkToggleOpen(false); setBulkToggleError(""); }, [kind, page, search, scopedOrganizationId, folder, assetType, showDisabled]);
  async function archiveSelectedDocuments() {
    if (!selectedDocumentIds.length || bulkArchiving) return;
    const target = bulkArchiveTarget;
    setBulkArchiving(true); setBulkArchiveError("");
    try {
      if (kind !== "documents") {
        const results = await Promise.allSettled(selectedDocumentIds.map((id) =>
          kind === "passwords"
            ? setPasswordArchived.mutate({ password_id: id, archived: target })
            : tables.update(entry.table, id, { archived: target }),
        ));
        const changed = results.filter((result) => result.status === "fulfilled").length;
        const failed = results.length - changed;
        setBulkArchiveNotice(`${changed} ${lowerLabel(changed === 1 ? entry.singular : entry.label)} ${target ? "archived" : "restored"}.`);
        if (failed) setBulkArchiveError(`${failed} could not be ${target ? "archived" : "restored"}.`);
        setSelectedDocumentIds([]); setBulkArchiveOpen(false); setCatalogRefreshKey((value) => value + 1);
        return;
      }
      const result = await bulkArchive.mutate({ document_ids: selectedDocumentIds, archived: target });
      const changed = (target ? result.archived_document_ids : result.restored_document_ids)?.length ?? 0;
      const unchanged = (target ? result.already_archived_document_ids : result.already_active_document_ids)?.length ?? 0;
      const pending = result.pending_index_cleanup_document_ids?.length ?? 0;
      setBulkArchiveNotice(`${changed} document${changed === 1 ? "" : "s"} ${target ? "archived" : "restored"}${unchanged ? `; ${unchanged} ${unchanged === 1 ? "was" : "were"} already ${target ? "archived" : "active"}` : ""}${pending ? `; search indexing is pending for ${pending}` : ""}.`);
      setSelectedDocumentIds([]); setBulkArchiveOpen(false); setCatalogRefreshKey((value) => value + 1);
    } catch (archiveError) { setBulkArchiveError(isDenied(archiveError) ? `Your Bifrost role cannot ${target ? "archive" : "restore"} this document selection.` : errorText(archiveError)); }
    finally { setBulkArchiving(false); }
  }
  async function toggleSelectedRecords() {
    if (!selectedDocumentIds.length || bulkToggling) return;
    if (selectedDocumentIds.length > 100) { setBulkToggleError("Select at most 100 records at a time."); return; }
    setBulkToggling(true); setBulkToggleError("");
    const results = await Promise.allSettled(selectedDocumentIds.map((id) =>
      kind === "flexible-assets"
        ? bulkUpdateRecord.mutate({ kind, record_id: id, values: { is_enabled: bulkToggleEnabled } })
        : tables.update(entry.table, id, { is_enabled: bulkToggleEnabled })));
    const succeeded = results.filter((result) => result.status === "fulfilled").length;
    const failed = results.length - succeeded;
    if (failed) setBulkToggleError(`${failed} record${failed === 1 ? " could" : "s could"} not be ${bulkToggleEnabled ? "enabled" : "disabled"}. ${succeeded ? `${succeeded} record${succeeded === 1 ? " was" : "s were"} updated.` : ""}`);
    if (succeeded) setBulkToggleNotice(`${succeeded} ${lowerLabel(entry.singular)}${succeeded === 1 ? " was" : "s were"} ${bulkToggleEnabled ? "enabled" : "disabled"}.${selectionSourceWarning ? " IT Glue may overwrite source-mapped fields when it next syncs." : ""}`);
    setSelectedDocumentIds([]); setBulkToggleOpen(false); setCatalogRefreshKey((value) => value + 1); setBulkToggling(false);
  }
  async function moveSelectedDocuments() {
    if (!selectedDocumentIds.length || bulkMoving) return;
    if (selectedDocumentIds.length > 100) { setBulkMoveError(`Select at most 100 ${lowerLabel(entry.label)} at a time.`); return; }
    if (!bulkMoveFolderId) { setBulkMoveError("Choose a destination folder."); return; }
    setBulkMoving(true); setBulkMoveError("");
    const results = await Promise.allSettled(selectedRows.map((row) => {
      const values = { document_id: row.id, folder_id: bulkMoveFolderId };
      return String(row.source_system) === "bifrost" && String(row.status) === "draft" ? updateDraft.mutate(values) : updateDocument.mutate(values);
    }));
    const succeeded = results.filter((result) => result.status === "fulfilled").length;
    const failed = results.length - succeeded;
    const noun = (count: number) => lowerLabel(count === 1 ? entry.singular : entry.label);
    if (failed) setBulkMoveError(`${failed} ${noun(failed)} could not be moved.${succeeded ? ` ${succeeded} ${noun(succeeded)} moved.` : ""}`);
    if (succeeded) setBulkMoveNotice(`${succeeded} ${noun(succeeded)} moved to the selected folder.`);
    setSelectedDocumentIds([]); setBulkMoveOpen(false); setBulkMoveFolderId(""); setCatalogRefreshKey((value) => value + 1); setBulkMoving(false);
  }
  const tableMinWidth = kind === "locations" ? "48rem" : kind === "flexible-assets" ? "52rem" : kind === "documents" ? (compactList ? "0" : "40rem") : "40rem";
  const wikiIndex = kind === "documents" && Boolean(scopedOrganizationId) && isScopedRoute;
  const newDocumentPath = `${scopedOrganizationId ? `/org/${encodeURIComponent(scopedOrganizationId)}/documents/new` : "/documents/new"}${folder ? `?folder=${encodeURIComponent(folder)}` : ""}`;
  const showsTable = !(kind === "flexible-assets" && !assetType && !search.trim()) && !(siteTypeKey && siteView === "overview");
  const page_ = <div className={`docs-page${showsTable ? " docs-page--table" : ""}${wikiIndex ? " wiki-index" : ""}${kind === "documents" && compactList ? " doc-list--compact" : ""}`}>
    {wikiIndex ? <FolderOverview organizationId={scopedOrganizationId} folderId={folder} total={data.loading ? undefined : data.total} actions={canWrite ? <BfButton icon={<Plus size={15} />} onClick={() => navigate(newDocumentPath)}>New document</BfButton> : undefined} /> : <section className="page-heading catalog-heading"><div>{forcedKind && !scopedOrganizationId ? <p className="section-kicker">Global view</p> : null}<h1>{isScopedRoute || forcedKind ? (kind === "flexible-assets" && assetType && assetTypeNames[assetType]) || entry.label : "Records"}</h1>{(isScopedRoute || forcedKind) && <p>{entry.description}</p>}</div><div className="page-heading__actions">{canWrite && kind !== "passwords" && kind !== "flexible-asset-types" && <BfButton aria-label={`New ${lowerLabel(entry.singular)}`} icon={<Plus size={15} />} onClick={() => kind === "documents" ? navigate(scopedOrganizationId ? `/org/${encodeURIComponent(scopedOrganizationId)}/documents/new` : "/documents/new") : setCreateOpen(true)}><span className="catalog-create-label">New {lowerLabel(entry.singular)}</span><span className="catalog-create-short">New</span></BfButton>}</div></section>}
    <CatalogToolbar label={`Search ${lowerLabel(entry.label)}`} value={search} onValueChange={value => change({ q: value, page: 1 })} placeholder={`Search by ${entry.searchLabel}`}>
      {!isScopedRoute && !forcedKind ? <BfSelect label="Record type" value={kind} options={catalogEntries.map(item => ({ value: item.kind, label: item.label }))} onValueChange={value => { if (isCatalogKind(value)) change({ type: value, page: 1, q: "" }); }} /> : null}
      {siteTypeKey ? <div className="sh-view-toggle" role="group" aria-label="View"><button type="button" aria-pressed={siteView === "overview"} onClick={() => setSiteView("overview")}>Health</button><button type="button" aria-pressed={siteView === "table"} onClick={() => setSiteView("table")}>Table</button></div> : null}
      {supportsVisibilityFilter && !(kind === "flexible-assets" && !assetType && !search.trim()) && <div className="catalog-visibility-filter"><BfSwitch label={ARCHIVABLE_KINDS.includes(kind) ? "Show archived" : "Show disabled"} checked={showDisabled} onChange={checked => change({ showDisabled: checked, page: 1 })} /></div>}
    </CatalogToolbar>

    <div className={showsTable ? "docs-table-region" : "min-w-0"}>{kind === "flexible-assets" && assetType && !forcedAssetTypeId ? <p className="muted"><BfButton variant="ghost" onClick={() => change({ assetType: null, page: 1 })}>← All asset types</BfButton></p> : null}{siteTypeKey && siteView === "overview" ? <SiteHealthBoard typeKey={siteTypeKey} organizationId={scopedOrganizationId ?? ""} search={search} organizationNames={organizationNames} hrefFor={(check) => recordPath(kind, check.target_id, scopedOrganizationId, "")} /> : kind === "flexible-assets" && !assetType && !search.trim() ? <AssetTypeGrid onSelect={(typeId) => scopedOrganizationId ? change({ assetType: typeId, page: 1 }) : navigate(`/global/assets/${encodeURIComponent(typeId)}`)} /> : <BfDataTable rows={data.rows} columns={columns} getRowId={(row) => row.id} ariaLabel={entry.label} caption={`${data.total} ${data.total === 1 ? lowerLabel(entry.singular) : lowerLabel(entry.label)}`} loading={data.loading} error={data.error ? { title: isDenied(data.error) ? "Catalog access denied" : "Catalog could not load", description: isDenied(data.error) ? "Your Bifrost role cannot read this record type." : errorText(data.error), onRetry: () => change({ page }) } : undefined} emptyState={{ title: search.trim() ? "No matching records" : "No records yet", description: search.trim() ? "Try a different name." : "Records appear here as documentation is added." }} pagination={{ page, pageSize: PAGE_SIZE, total: data.total, onPageChange: (nextPage) => change({ page: nextPage }) }} sort={catalogSort} onSortChange={(nextSort) => { setCatalogSort(nextSort); change({ page: 1 }); }} minWidth={tableMinWidth} selection={canSelectRows ? "multiple" : "none"} selectedRowIds={selectedDocumentIds} onSelectionChange={canSelectRows ? setSelectedDocumentIds : undefined} isRowSelectable={undefined} toolbar={canSelectRows && selectedDocumentIds.length > 0 ? <><span>{`${selectedDocumentIds.length} selected`}</span><div className="catalog-bulk-actions" role="group" aria-label="Selected record actions">{canBulkMove ? <BfButton variant="secondary" disabled={!selectedDocumentIds.length || bulkMoving} onClick={() => setBulkMoveOpen(true)}>{bulkMoving ? "Moving" : "Move selected"}</BfButton> : null}{canBulkArchive ? <><BfButton variant="secondary" disabled={!selectedDocumentIds.length || bulkArchiving} icon={bulkArchiving && bulkArchiveTarget ? <Loader2 className="spin" size={15} /> : <Archive size={15} />} onClick={() => { setBulkArchiveTarget(true); setBulkArchiveOpen(true); }}>{bulkArchiving && bulkArchiveTarget ? "Archiving" : "Archive selected"}</BfButton>{showDisabled ? <BfButton variant="secondary" disabled={!selectedDocumentIds.length || bulkArchiving} icon={bulkArchiving && !bulkArchiveTarget ? <Loader2 className="spin" size={15} /> : <ArchiveRestore size={15} />} onClick={() => { setBulkArchiveTarget(false); setBulkArchiveOpen(true); }}>{bulkArchiving && !bulkArchiveTarget ? "Restoring" : "Restore selected"}</BfButton> : null}</> : null}{canBulkToggle ? <><BfButton variant="secondary" disabled={!selectedDocumentIds.length || bulkToggling} onClick={() => { setBulkToggleEnabled(true); setBulkToggleOpen(true); }}>Enable selected</BfButton><BfButton variant="danger" disabled={!selectedDocumentIds.length || bulkToggling} onClick={() => { setBulkToggleEnabled(false); setBulkToggleOpen(true); }}>Disable selected</BfButton></> : null}</div></> : undefined} getRowHref={row => baseHref + recordPath(kind, row.id, scopedOrganizationId, assetType ?? "")} onRowActivate={row => {
      if (kind === "documents" || !openRecord) navigate(recordPath(kind, row.id, scopedOrganizationId, assetType ?? ""));
      else openRecord({ kind, id: row.id, orgId: scopedOrganizationId || asText(row.organization_id, ""), typeId: assetType || asText(row.flexible_asset_type_id, "") });
    }} />}</div>
    {bulkArchiveNotice && <BfAlert tone="success" title="Document archive complete">{bulkArchiveNotice}</BfAlert>}
    {bulkArchiveError && <BfAlert tone="danger" title="Document archive failed">{bulkArchiveError}</BfAlert>}
    {bulkMoveNotice && <BfAlert tone="success" title="Documents moved">{bulkMoveNotice}</BfAlert>}
    {bulkMoveError && <BfAlert tone="danger" title="Document move incomplete">{bulkMoveError}</BfAlert>}
    {bulkToggleNotice && <BfAlert tone="success" title="Bulk update complete">{bulkToggleNotice}</BfAlert>}
    {bulkToggleError && <BfAlert tone="danger" title="Bulk update incomplete">{bulkToggleError}</BfAlert>}
    {canWrite && kind !== "flexible-asset-types" && createOpen && <CreateRecordDialog entry={entry} initialAssetTypeId={assetType ?? ""} onClose={() => setCreateOpen(false)} onCreated={(id) => navigate(recordPath(kind, id, scopedOrganizationId, assetType ?? ""))} />}
    {canBulkArchive && <BfDialog open={bulkArchiveOpen} onOpenChange={(open) => { if (!bulkArchiving) setBulkArchiveOpen(open); }} title={`${bulkArchiveTarget ? "Archive" : "Restore"} selected ${lowerLabel(entry.label)}?`} description={kind === "documents" ? (bulkArchiveTarget ? "Archived documents leave the folder tree, search and the agent's knowledge, but keep their content, attachments and audit history. Turn on Show archived to find and restore them." : "Restored documents return to the folder tree, search and the agent's knowledge.") : (bulkArchiveTarget ? `Archived ${lowerLabel(entry.label)} are hidden from lists and counts but keep their history. Turn on Show archived to find and restore them.` : `Restored ${lowerLabel(entry.label)} return to lists and counts.`)} footer={<><BfButton variant="secondary" disabled={bulkArchiving} onClick={() => setBulkArchiveOpen(false)}>Cancel</BfButton><BfButton variant={bulkArchiveTarget ? "danger" : "primary"} disabled={bulkArchiving} onClick={archiveSelectedDocuments}>{`${bulkArchiveTarget ? "Archive" : "Restore"} ${selectedDocumentIds.length} ${lowerLabel(selectedDocumentIds.length === 1 ? entry.singular : entry.label)}`}</BfButton></>}>{selectionSourceWarning ? <p className="muted">IT Glue still owns imported records until cutover: if one changes in IT Glue, the next sync applies IT Glue's archive state.</p> : null}</BfDialog>}
    {canBulkMove && <BfDialog open={bulkMoveOpen} onOpenChange={(open) => { if (!bulkMoving) setBulkMoveOpen(open); }} title={`Move selected ${lowerLabel(entry.label)}?`} description={kind === "documents" ? "Move up to 100 documents to a folder in this organization. Drafts and published records retain their current publication state." : "Move up to 100 passwords to a folder in this organization."} footer={<><BfButton variant="secondary" disabled={bulkMoving} onClick={() => setBulkMoveOpen(false)}>Cancel</BfButton><BfButton disabled={bulkMoving || !bulkMoveFolderId} onClick={moveSelectedDocuments}>{`${bulkMoving ? "Moving" : "Move"} ${selectedDocumentIds.length} ${lowerLabel(selectedDocumentIds.length === 1 ? entry.singular : entry.label)}`}</BfButton></>}>{selectionSourceWarning && <BfAlert tone="warning" title="Source-mapped records">Moving an IT Glue record changes its Bifrost folder until the next source update overwrites mapped fields.</BfAlert>}<DocumentFolderField organizationId={scopedOrganizationId} value={bulkMoveFolderId} onValueChange={setBulkMoveFolderId} label="Destination folder" />{bulkMoveError && <BfAlert tone="danger" title={`Could not move ${lowerLabel(entry.label)}`}>{bulkMoveError}</BfAlert>}</BfDialog>}
    {canBulkToggle && <BfDialog open={bulkToggleOpen} onOpenChange={(open) => { if (!bulkToggling) setBulkToggleOpen(open); }} title={`${bulkToggleEnabled ? "Enable" : "Disable"} selected ${lowerLabel(entry.label)}?`} description={`This updates the enabled state of the selected ${lowerLabel(entry.label)}.`} footer={<><BfButton variant="secondary" disabled={bulkToggling} onClick={() => setBulkToggleOpen(false)}>Cancel</BfButton><BfButton variant={bulkToggleEnabled ? "primary" : "danger"} disabled={bulkToggling} onClick={toggleSelectedRecords}>{`${bulkToggleEnabled ? "Enable" : "Disable"} ${selectedDocumentIds.length} ${lowerLabel(entry.singular)}${selectedDocumentIds.length === 1 ? "" : "s"}`}</BfButton></>}>{selectionSourceWarning ? <BfAlert tone="warning" title="Source-mapped records">IT Glue may overwrite these changes when the source next syncs.</BfAlert> : <p className="muted">This action changes only the enabled state; password metadata is excluded.</p>}</BfDialog>}
  </div>;
  if (withinWorkspace) return page_;
  return <DocumentWorkspace isAdmin={isAdmin} canWrite={canWrite} enabled={kind === "documents"} selectedFolderId={folder} onSelect={(folderId) => change({ folder: folderId, page: 1 })}>{page_}</DocumentWorkspace>;
}

function useImageUploader(organizationId: string, documentId: string | undefined, restricted: boolean) {
  const ensureGrant = useWorkflowMutation(attachmentWorkflowRefs.ensureGrant);
  const registerAttachment = useWorkflowMutation(attachmentWorkflowRefs.register);
  return async (file: File): Promise<string> => {
    if (!documentId) throw new Error("Save the document before inserting images.");
    if (!organizationId) throw new Error("This document has no Bifrost organization for image storage.");
    const attachmentId = crypto.randomUUID();
    const fileName = safeAttachmentFileName(file.name);
    const location = attachmentLocation(restricted);
    const path = nativeAttachmentPath(organizationId, documentId, attachmentId, fileName);
    const contentType = file.type || "application/octet-stream";
    let uploaded = false;
    try {
      await ensureGrant.mutate({ organization_id: organizationId });
      uploaded = true;
      await files.upload(path, file, { location, scope: organizationId, contentType });
      await registerAttachment.mutate({ parent_document_id: documentId, storage_path: path, file_name: fileName, content_type: contentType, size_bytes: file.size });
      return `bifrost-attachment:${attachmentId}`;
    } catch (uploadError) {
      if (uploaded) {
        try { await files.delete(path, { location, scope: organizationId }); } catch { /* surface the primary failure */ }
      }
      throw uploadError instanceof Error ? uploadError : new Error(String(uploadError));
    }
  };
}
function useNamedRecordReference(entry: CatalogEntry | null, id: string | undefined, organizationId?: string) {
  const record = useRecord(entry?.table ?? "docs-documents", entry ? id : undefined, 0, true, organizationId);
  const matches = Boolean(entry && id && record.row?.id === id && (!organizationId || record.row.organization_id === organizationId));
  return {
    fields: matches && !record.error ? record.row!.fields : undefined,
    icon: matches && !record.error ? record.row!.icon : undefined,
    name: matches && !record.error ? asText(record.row!.name, `Untitled ${lowerLabel(entry!.singular)}`) : null,
    loading: Boolean(entry && id && record.loading && !matches),
    denied: Boolean(record.error && isDenied(record.error)),
  };
}

function FolderReference({ kind, folderId, organizationId, emptyLabel = "No folder" }: { kind: "document-folders" | "password-folders"; folderId: unknown; organizationId: unknown; emptyLabel?: string }) {
  const id = typeof folderId === "string" ? folderId.trim() : "";
  const scope = typeof organizationId === "string" ? organizationId.trim() : "";
  const target = useNamedRecordReference(catalogEntry(kind), scope && id ? id : undefined, scope);
  if (!id) return <span>{emptyLabel}</span>;
  if (target.loading) return <span className="muted">Loading folder…</span>;
  return target.name ? <Link className="record-reference-link" to={`/${kind}/${encodeURIComponent(id)}`} title={target.name}>{target.name}</Link>
    : <span className="muted">{target.denied ? "Restricted folder" : "Folder unavailable"}</span>;
}

function MetadataCard({ icon: Icon, title, fields }: { icon: React.ComponentType<{ size?: number | string; className?: string; ["aria-hidden"]?: boolean | "true" | "false" }>; title: string; fields: Array<[string, unknown]> }) {
  return <section className="record-content"><h2><Icon size={18} aria-hidden="true" />{title}</h2><div className="metadata-grid">{fields.map(([label, value]) => <dl key={label}><dt>{label}</dt><dd>{isValidElement(value) ? value : asText(value)}</dd></dl>)}</div></section>;
}
function RecordNotes({ row }: { row: Row }) {
  const notes = asText(row.notes, "");
  return <PropertySection title="Notes" icon={FileText}>{!notes ? <p className="record-section__empty">No notes yet.</p> : looksLikeHtml(notes) ? <RichContent html={notes} organizationId={asText(row.organization_id, "")} /> : <p className="record-notes">{notes}</p>}</PropertySection>;
}
/** Password records attached to another record (IT Glue embedded passwords), fetched with the caller's own access. */
function useAttachedPasswords(organizationId: string, where: Record<string, unknown> | null, refreshKey: number) {
  const whereKey = where ? JSON.stringify(where) : "";
  const [state, setState] = useState<{ rows: Row[]; loading: boolean }>({ rows: [], loading: Boolean(whereKey) });
  useEffect(() => {
    if (!organizationId || !whereKey) { setState({ rows: [], loading: false }); return; }
    let active = true;
    setState(current => ({ ...current, loading: true }));
    tables.query("docs-passwords", { where: { organization_id: organizationId, archived: false, ...JSON.parse(whereKey) }, limit: 100, offset: 0, order_by: "name", order_dir: "asc" })
      .then(result => { if (active) setState({ rows: (result.documents ?? []).map(document => flatten(document)).filter((item): item is Row => item !== null), loading: false }); })
      .catch(() => { if (active) setState({ rows: [], loading: false }); });
    return () => { active = false; };
  }, [organizationId, whereKey, refreshKey]);
  return state;
}
function AttachedSecret({ item, canManage, onChanged }: { item: Row; canManage: boolean; onChanged: () => void }) {
  return <span className="record-embedded-secret">{item.username ? <span className="record-prop__mono">{String(item.username)}</span> : null}<SecretField compact passwordId={item.id} hasPassword={Boolean(item.has_password || item.secret_ciphertext)} hasTotp={Boolean(item.has_totp)} itglueOtp={Boolean(item.itglue_otp_enabled)} canEdit={canManage} onChanged={onChanged} /></span>;
}
/** Passwords IT Glue attached to a configuration or location, each with the usual reveal and copy controls. */
function AttachedPasswords({ row, organizationId, resourceType, canManage }: { row: Row; organizationId: string; resourceType: "configurations" | "locations"; canManage: boolean }) {
  const [refresh, setRefresh] = useState(0);
  const sourceId = asText(row.source_id, "");
  const attached = useAttachedPasswords(organizationId, sourceId ? { resource_type: resourceType, resource_id: sourceId } : null, refresh);
  if (!attached.rows.length) return null;
  return <PropertySection title="Passwords" icon={KeyRound} rows={attached.rows.map(item => ({ label: asText(item.name, "Password"), wide: true, value: <AttachedSecret item={item} canManage={canManage} onChanged={() => setRefresh(value => value + 1)} /> }))} />;
}
function FlexibleAssetSheet({ row, organizationId, canManage }: { row: Row; organizationId: string; canManage: boolean }) {
  const [passwordRefresh, setPasswordRefresh] = useState(0);
  const cards = useMemo(() => integrationCards(row), [row.integration_cards, row.integration_card, row.source_system]);
  const { brands } = useIntegrationBranding(cards.map((entry) => entry.source.split(".")[0]));
  const secretRefs = useMemo(() => {
    const refs = row.secret_refs && typeof row.secret_refs === "object" && !Array.isArray(row.secret_refs) ? row.secret_refs as Record<string, unknown> : {};
    return Object.fromEntries(Object.entries(refs).filter((entry): entry is [string, string] => typeof entry[1] === "string" && entry[1] !== ""));
  }, [row.secret_refs]);
  const refIds = [...new Set(Object.values(secretRefs))].sort();
  const embedded = useAttachedPasswords(organizationId, refIds.length ? { resource_type: "flexible-asset-traits", source_id: { in: refIds } } : null, passwordRefresh);
  const passwordsBySource = new Map(embedded.rows.map(item => [asText(item.source_id, ""), item]));
  const typeId = asText(row.flexible_asset_type_id, "");
  const [fields, setFields] = useState<ReturnType<typeof safeAssetFields>>([]);
  const [protectedNames, setProtectedNames] = useState<Map<string, string>>(new Map());
  useEffect(() => { let active = true; if (!typeId) { setFields([]); setProtectedNames(new Map()); return; } tables.get("docs-flexible-asset-types", typeId, organizationId || undefined).then(document => { if (active) { setFields(safeAssetFields(document?.data?.fields)); setProtectedNames(protectedAssetFieldNames(document?.data?.fields)); } }).catch(() => { if (active) { setFields([]); setProtectedNames(new Map()); } }); return () => { active = false; }; }, [typeId, organizationId]);
  const traits = typeof row.traits === "object" && row.traits !== null ? row.traits as Record<string, unknown> : {};
  const known = new Set(fields.map(field => field.key));
  const secretFields = new Set(Array.isArray(row.secret_fields) ? row.secret_fields.map(String) : []);
  const sections: Array<{ title: string; rows: PropertyRow[] }> = [{ title: "Details", rows: [] }];
  let unavailable = 0;
  const secretRow = (key: string, label: string): PropertyRow => {
    const item = secretRefs[key] ? passwordsBySource.get(secretRefs[key]) : undefined;
    if (!item && !embedded.loading && (protectedNames.has(key) || secretRefs[key])) unavailable += 1;
    return { label, wide: true, value: item ? <AttachedSecret item={item} canManage={canManage} onChanged={() => setPasswordRefresh(value => value + 1)} /> : <span className="muted">{embedded.loading ? "Loading…" : "Protected"}</span> };
  };
  for (const field of fields) {
    if (field.type === "header") { sections.push({ title: field.name, rows: [] }); continue; }
    const value = traits[field.key];
    if (value === "[REDACTED]") { sections[sections.length - 1].rows.push(secretRow(field.key, field.name)); continue; }
    const linked = value && typeof value === "object" && !Array.isArray(value) && Array.isArray((value as Record<string, unknown>).values);
    sections[sections.length - 1].rows.push({ label: field.name, value: field.type === "relationship" ? <RecordChip value={value} target={field.options[0]?.value} organizationId={organizationId} /> : linked ? <LinkedTraitValue value={value as Record<string, unknown>} organizationId={organizationId} /> : ["textbox", "richtext"].includes(field.type) && typeof value === "string" && looksLikeHtml(value) ? <RichContent html={value} organizationId={organizationId} /> : ["textbox", "richtext"].includes(field.type) && value != null ? <span className="whitespace-pre-wrap">{typeof value === "object" ? JSON.stringify(value, null, 2) : String(value)}</span> : displayAssetValue(field, value), stacked: ["textbox", "richtext"].includes(field.type), href: field.type === "url" ? safeHref(value) : undefined, copy: ["text", "url"].includes(field.type) });
  }
  for (const [key, value] of Object.entries(traits)) {
    if (known.has(key)) continue;
    const label = protectedNames.get(key) ?? key.replace(/[-_]+/g, " ").replace(/^./, c => c.toUpperCase());
    if (value === "[REDACTED]" || secretFields.has(key)) { sections[0].rows.push(secretRow(key, label)); continue; }
    const linked = value && typeof value === "object" && !Array.isArray(value) && Array.isArray((value as Record<string, unknown>).values);
    sections[0].rows.push({ label, value: linked ? <LinkedTraitValue value={value as Record<string, unknown>} organizationId={organizationId} /> : typeof value === "object" ? <TraitValue value={value} /> : value });
  }
  return <>
    {sections.filter(section => section.rows.length).map((section, index) => <PropertySection key={`${section.title}-${index}`} title={section.title} icon={index === 0 ? Layers : undefined} rows={section.rows} />)}
    <RackPlacement organizationId={organizationId} assetId={row.id} />
    {cards.map((entry, index) => <IntegrationCard key={`${entry.source}:${index}`} card={entry.card} source={entry.source} branding={brands[entry.source.split(".")[0]]} />)}
    {!Object.keys(traits).length && !cards.length && <PropertySection title="Details" icon={Layers}><p className="record-section__empty">This asset has no recorded fields.</p></PropertySection>}
    {typeId === CONFIGURATION_ASSET_TYPE_ID && <AttachedPasswords row={row} organizationId={organizationId} resourceType="configurations" canManage={canManage} />}
    {unavailable > 0 && <div className="record-callout" role="note"><span><strong>{unavailable} protected field{unavailable === 1 ? "" : "s"} cannot be revealed here</strong>{refIds.length ? "Your access does not include these passwords, or they were removed." : "Their values arrive with the next IT Glue sync."}</span></div>}
  </>;
}
function TraitValue({ value }: { value: unknown }) {
  if (value === null || value === undefined || value === "") return <>—</>;
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return <>{String(value)}</>;
  if (Array.isArray(value) || (typeof value === "object" && Array.isArray((value as Record<string, unknown>).values))) {
    const labels = assetTagLabels(value);
    if (labels) return <>{labels}</>;
  }
  return <>{JSON.stringify(value)}</>;
}
function Metadata({ entry, row, heading, canManage = false, onChanged }: { entry: CatalogEntry; row: Row; heading?: React.ReactNode; canManage?: boolean; onChanged?: () => void }) {
  const { settings: docsSettings } = useDocsSettings();
  const { viewerId } = useDocsOrganizations();
  if (entry.kind === "documents") {
    const content = asText(row.content, "");
    return <article className="document-content" aria-label="Document content">{heading}{!content ? <p className="muted">No document content was returned by the source.</p> : looksLikeHtml(content) ? <RichContent html={content} organizationId={asText(row.organization_id, "")} /> : <DocumentBody content={content} />}</article>;
  }
  const organizationId = asText(row.organization_id, "");
  const sourceHref = docsSettings.itglueLinksEnabled ? sourceUrl(row) : null;
  if (entry.kind === "passwords") return <>
    <PropertySection title="Credential" icon={KeyRound} rows={[
      { label: "Username", value: row.username, copy: true, mono: true },
      { label: "Website", value: row.url, copy: true, href: safeHref(row.url) },
      { label: "Category", value: row.category_name },
      { label: "Folder", value: <FolderReference key={`${viewerId}:${row.folder_id}:${row.organization_id}`} kind="password-folders" folderId={row.folder_id} organizationId={row.organization_id} /> },
    ]}>
      <div className="record-secret"><span className="record-secret__label">Password</span><SecretField passwordId={row.id} hasPassword={Boolean(row.has_password || row.secret_ciphertext)} hasTotp={Boolean(row.has_totp)} itglueOtp={Boolean(row.itglue_otp_enabled)} canEdit={canManage} onChanged={onChanged} />{sourceHref ? <a className="record-prop__link record-secret__source" href={sourceHref} target="_blank" rel="noreferrer">Open in IT Glue<ExternalLink size={12} aria-hidden="true" /></a> : null}</div>
    </PropertySection>
    <RecordNotes row={row} />
  </>;
  if (entry.kind === "locations") {
    const street = [asText(row.address_1, ""), asText(row.address_2, "")].filter(Boolean).join(", ");
    const address = [street, asText(row.city, ""), [asText(row.region, ""), asText(row.postal_code, "")].filter(Boolean).join(" "), asText(row.country, "")].filter(Boolean).join(", ");
    return <>
      <PropertySection title="Location" icon={MapPin} rows={[
        { label: "Address", value: address ? <span className="record-address">{address}<a className="record-prop__link" href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}`} target="_blank" rel="noopener noreferrer">Map<ExternalLink size={12} aria-hidden="true" /></a></span> : null, wide: true },
        { label: "Phone", value: row.phone ? <a className="record-prop__link" href={`tel:${String(row.phone).replace(/[^+\d]/g, "")}`}>{String(row.phone)}</a> : null },
        { label: "Country", value: row.country },
      ]} />
      <RackPlacement organizationId={organizationId} locationId={row.id} />
      <AttachedPasswords row={row} organizationId={organizationId} resourceType="locations" canManage={canManage} />
      <RecordNotes row={row} />
    </>;
  }
  if (entry.kind === "domains") return <>
    <PropertySection title="Domain" icon={Globe} rows={[
      { label: "Domain", value: row.name, copy: true, mono: true },
      { label: "Registrar", value: row.registrar_name },
      { label: "Expires", value: row.expires_on ? <ExpiryDate value={row.expires_on} /> : null },
    ]} />
    <SiteHealthPanel typeKey="domains" targetId={row.id} organizationId={organizationId} canCheck={canManage} />
    <RecordNotes row={row} />
  </>;
  if (entry.kind === "ssl-certificates") return <>
    <PropertySection title="Certificate" icon={ShieldCheck} rows={[
      { label: "Host", value: row.host, copy: true, mono: true },
      { label: "Issued by", value: row.issued_by },
      { label: "Issuer organization", value: row.issuer_organization },
      { label: "Valid until", value: row.valid_until ? <ExpiryDate value={row.valid_until} /> : null },
      { label: "Signature algorithm", value: row.signature_algorithm },
    ]} />
    <SiteHealthPanel typeKey="ssl-certificates" targetId={row.id} organizationId={organizationId} canCheck={canManage} />
    {typeof row.certificate === "string" && row.certificate.trim() ? <PropertySection title="Public certificate" icon={CalendarClock} rows={[{ label: "PEM", value: <pre className="record-certificate">{row.certificate}</pre>, copy: true, stacked: true }]} /> : null}
    <RecordNotes row={row} />
  </>;
  if (entry.kind === "flexible-assets") return <FlexibleAssetSheet row={row} organizationId={organizationId} canManage={canManage} />;
  if (entry.kind === "flexible-asset-types") {
    const fields = Array.isArray(row.fields) ? row.fields as Array<Record<string, unknown>> : [];
    const sections: Array<{ title: string; fields: Array<Record<string, unknown>> }> = [];
    let current: Array<Record<string, unknown>> = [];
    let untitled = 0;
    const flush = (title?: string) => {
      if (current.length) sections.push({ title: title ?? `Section ${++untitled}`, fields: current });
      current = [];
    };
    for (const field of fields) {
      const attrs = (field.attributes ?? field) as Record<string, unknown>;
      if (String(attrs.kind ?? "") === "Header") {
        flush(typeof attrs.name === "string" && attrs.name ? attrs.name : undefined);
        continue;
      }
      current.push(attrs);
    }
    flush();
    return <>
      <MetadataCard icon={Layers} title="Asset type" fields={[["Icon", row.icon], ["Fields", `${fields.length} field definition${fields.length === 1 ? "" : "s"}`]]} />
      {sections.length ? sections.map((section) => (
        <section key={section.title} className="record-content"><h2>{section.title}</h2><div className="metadata-grid">{section.fields.map((field, index) => {
          const name = typeof field.name === "string" && field.name ? field.name : `Field ${index + 1}`;
          const detail = [String(field.kind ?? "field"), field.required ? "required" : null, typeof field.hint === "string" && field.hint ? field.hint : null].filter(Boolean).join(" · ");
          return <dl key={`${name}-${index}`}><dt>{name}</dt><dd>{detail || "—"}</dd></dl>;
        })}</div></section>
      )) : <p className="muted">No field definitions returned.</p>}
    </>;
  }
  const fields: Array<[string, unknown]> = [["Parent folder", <FolderReference key={`${viewerId}:${entry.kind}:${row.parent_id}:${row.organization_id}`} kind={entry.kind === "password-folders" ? "password-folders" : "document-folders"} folderId={row.parent_id} organizationId={row.organization_id} emptyLabel="Top-level folder" />], ["Hierarchy", Array.isArray(row.ancestor_ids) ? `${row.ancestor_ids.length} ancestor${row.ancestor_ids.length === 1 ? "" : "s"}` : "Top-level folder"], ["Restricted", row.restricted ? "Yes" : "No"]];
  return <section className="metadata-grid" aria-label={`${entry.singular} metadata`}>{fields.map(([label, value]) => <dl key={label}><dt>{label}</dt><dd>{isValidElement(value) ? value : asText(value)}</dd></dl>)}</section>;
}

function useAttachmentPanelState() {
  const [refreshKey, setRefreshKey] = useState(0);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState(""); const [downloading, setDownloading] = useState(""); const [uploading, setUploading] = useState(false); const [removing, setRemoving] = useState(""); const [removalCandidate, setRemovalCandidate] = useState<Row | null>(null);
  return { refreshKey, setRefreshKey, selectedFile, setSelectedFile, dragging, setDragging, error, setError, downloading, setDownloading, uploading, setUploading, removing, setRemoving, removalCandidate, setRemovalCandidate };
}

function Attachments({ record: parentRecord, parentType, canAttach, canManage, isAdmin, presentation, state }: { record?: Row; parentType: NativeAttachmentParentType; canAttach: boolean; canManage: boolean; isAdmin: boolean; presentation?: "card" | "panel"; state?: ReturnType<typeof useAttachmentPanelState> }) {
  const localState = useAttachmentPanelState();
  const { refreshKey, setRefreshKey, selectedFile, setSelectedFile, dragging, setDragging, error, setError, downloading, setDownloading, uploading, setUploading, removing, setRemoving, removalCandidate, setRemovalCandidate } = state ?? localState;
  const parentId = parentRecord?.id ?? "";
  const attachmentRows = useRelatedRows("docs-attachments", { parent_id: parentId, parent_type: parentType }, refreshKey, typeof parentRecord?.organization_id === "string" ? parentRecord.organization_id : undefined);
  const visibleAttachments = attachmentRows.rows.filter(file => file.file_kind !== "document_image");
  const ensureFileGrant = useWorkflowMutation(attachmentWorkflowRefs.ensureGrant);
  const registerAttachment = useWorkflowMutation(attachmentWorkflowRefs.register);
  const deleteAttachment = useWorkflowMutation(attachmentWorkflowRefs.delete);
  const inputRef = useRef<HTMLInputElement>(null);
  const isRestricted = Boolean(parentRecord?.restricted);
  const mayManage = Boolean(parentRecord && canManage && (!isRestricted || isAdmin));
  async function download(file: Row) {
    const path = typeof file.storage_path === "string" ? file.storage_path : ""; const location = typeof file.storage_location === "string" ? file.storage_location : "";
    if (file.quarantined) { setError(asText(file.integrity_error, "This attachment is quarantined because its stored content could not be verified.")); return; }
    if (!path || !location) { setError("This attachment has no available managed-file path."); return; }
    setError(""); setDownloading(file.id);
    try { const blob = await files.download(path, { location, scope: asText(parentRecord?.organization_id, "") }); const url = URL.createObjectURL(blob); const link = document.createElement("a"); link.href = url; link.download = asText(file.file_name, "attachment"); document.body.append(link); link.click(); link.remove(); window.setTimeout(() => URL.revokeObjectURL(url), 1000); }
    catch (downloadError) { setError(isDenied(downloadError) ? "You do not have permission to download this attachment." : "The attachment could not be downloaded. Try again or open the source record."); }
    finally { setDownloading(""); }
  }
  async function upload() {
    if (!parentRecord || !canAttach || !selectedFile || !mayManage) return;
    const organizationId = typeof parentRecord.organization_id === "string" ? parentRecord.organization_id.trim() : "";
    if (!organizationId) { setError("This record has no Bifrost organization for attachment storage."); return; }
    const attachmentId = crypto.randomUUID(); const fileName = safeAttachmentFileName(selectedFile.name); const location = attachmentLocation(isRestricted); // Original file prefixes remain part of the file grant contract.
    const segment = parentType === "flexible_assets" && parentRecord.flexible_asset_type_id === CONFIGURATION_ASSET_TYPE_ID ? "configurations" : parentType;
    const path = nativeAttachmentPath(organizationId, parentRecord.id, attachmentId, fileName, segment); const contentType = selectedFile.type || "application/octet-stream";
    let uploadStarted = false;
    setUploading(true); setError("");
    try {
      await ensureFileGrant.mutate({ organization_id: organizationId });
      uploadStarted = true;
      await files.upload(path, selectedFile, { location, scope: organizationId, contentType });
      await registerAttachment.mutate({ parent_document_id: parentRecord.id, parent_type: parentType, storage_path: path, file_name: fileName, content_type: contentType, size_bytes: selectedFile.size });
      setSelectedFile(null); if (inputRef.current) inputRef.current.value = "";
      setRefreshKey((value) => value + 1);
    } catch (uploadError) {
      if (uploadStarted) {
        try { await files.delete(path, { location, scope: organizationId }); } catch { /* The registration workflow remains the source of truth; surface the primary failure. */ }
      }
      setError(isDenied(uploadError) ? "Your Bifrost role cannot upload attachments for this record." : `The attachment could not be uploaded: ${errorText(uploadError)}`);
    } finally { setUploading(false); }
  }
  async function remove(file: Row) {
    setRemoving(file.id); setError("");
    try { await deleteAttachment.mutate({ attachment_id: file.id }); setRefreshKey((value) => value + 1); return true; }
    catch (removeError) { setError(isDenied(removeError) ? "Your Bifrost role cannot delete this attachment." : `The attachment could not be deleted: ${errorText(removeError)}`); return false; }
    finally { setRemoving(""); }
  }
  const errorTitle = error.startsWith("Your Bifrost role") ? "Attachment access denied" : "Attachment action failed";
  return <UtilityCard presentation={presentation} className="attachments" title="Attachments" icon={<Download size={16} aria-hidden="true" />} actions={canAttach && mayManage ? <BfButton variant="ghost" aria-label={uploading ? "Uploading attachment" : "Upload attachment"} title={uploading ? "Uploading attachment" : "Upload attachment"} disabled={!selectedFile || uploading} icon={uploading ? <Loader2 className="spin" size={15} /> : <Upload size={15} />} onClick={upload} /> : undefined}>{canAttach && mayManage ? <div className="attachment-upload">
    <input ref={inputRef} type="file" aria-label="Choose attachment" disabled={uploading} hidden onChange={event => setSelectedFile(event.target.files?.[0] ?? null)} />
    <button type="button" className={`attachment-drop-zone${dragging ? " is-dragging" : ""}`} aria-label="Drop a file or browse" disabled={uploading} onClick={() => inputRef.current?.click()} onDragOver={event => { event.preventDefault(); if (!uploading) setDragging(true); }} onDragLeave={() => setDragging(false)} onDrop={event => { event.preventDefault(); setDragging(false); if (!uploading && event.dataTransfer.files[0]) setSelectedFile(event.dataTransfer.files[0]); }}><Upload size={16} aria-hidden="true" /><span>{selectedFile ? selectedFile.name : "Drop a file or browse"}</span></button>
  </div> : null}{parentRecord && canManage && isRestricted && !isAdmin ? <p className="muted">Restricted-record attachments require Bifrost Docs Administrator access.</p> : parentRecord && !canManage ? <p className="muted">Attachment uploads and deletion require Bifrost Docs Editor or Administrator access.</p> : null}{attachmentRows.loading && !attachmentRows.rows.length ? <p className="muted">Loading attachments…</p> : attachmentRows.error ? <BfAlert tone={isDenied(attachmentRows.error) ? "warning" : "danger"} title={isDenied(attachmentRows.error) ? "Attachments unavailable" : "Attachments could not load"}>{isDenied(attachmentRows.error) ? "Your Bifrost role cannot view attachment metadata for this record." : errorText(attachmentRows.error)}</BfAlert> : visibleAttachments.length ? <ul aria-busy={attachmentRows.loading}>{visibleAttachments.map((file) => <li key={file.id}>
    {file.quarantined ? <span className="attachment-file-name">{asText(file.file_name)}</span> : <button type="button" className="attachment-file-link" aria-label={`Download ${asText(file.file_name)}`} title={`${asText(file.file_name)} · ${asText(file.content_type)}`} disabled={downloading === file.id} onClick={() => download(file)}>{asText(file.file_name)}</button>}
    <small className="attachment-size">{formatBytes(file.size_bytes)}</small>
    <div className="attachment-actions">{mayManage ? <BfButton variant="ghost" className="attachment-delete is-destructive" aria-label={`Delete ${asText(file.file_name)}`} title={`Delete ${asText(file.file_name)}`} disabled={removing === file.id} icon={removing === file.id ? <Loader2 className="spin" size={15} /> : <Trash2 size={15} />} onClick={() => setRemovalCandidate(file)} /> : null}</div>
    {file.quarantined ? <small className="attachment-quarantine">Quarantined: {asText(file.integrity_error, "stored content could not be verified")}</small> : null}
  </li>)}</ul> : <p className="muted">No files attached.</p>}{error && <BfAlert tone="warning" title={errorTitle}>{error}</BfAlert>}{removalCandidate && <BfDialog open onOpenChange={(open) => { if (!open && removing !== removalCandidate.id) setRemovalCandidate(null); }} title="Delete attachment?" description="This permanently removes the attachment from Bifrost storage." footer={<><BfButton variant="secondary" disabled={removing === removalCandidate.id} onClick={() => setRemovalCandidate(null)}>Cancel</BfButton><BfButton variant="danger" disabled={removing === removalCandidate.id} onClick={async () => { if (await remove(removalCandidate)) setRemovalCandidate(null); }}>{removing === removalCandidate.id ? "Deleting" : "Delete attachment"}</BfButton></>}><p className="empty-copy">Delete {asText(removalCandidate.file_name, "this attachment")}?</p></BfDialog>}</UtilityCard>;
}

function RelationshipEditor({ item, parentId, parentOrganizationId, sourceType, onClose, onSaved }: { item?: Row; parentId: string; parentOrganizationId: string; sourceType: string; onClose: () => void; onSaved: () => void }) {
  async function save(result: CatalogSearchResult) {
    if (!parentOrganizationId || result.organizationId !== parentOrganizationId) throw new Error("Choose a record in this organization.");
    if (result.id === parentId && result.kind.replaceAll("-", "_") === sourceType.replaceAll("-", "_")) throw new Error("Choose a different record.");
    const values = {
      organization_id: parentOrganizationId, source_system: "bifrost",
      source_id: item?.source_id || crypto.randomUUID(), source_type: sourceType,
      source_destination_id: parentId, target_type: result.kind.replaceAll("-", "_"),
      target_source_id: result.sourceId, target_destination_id: result.id,
      relationship_type: asText(item?.relationship_type, "related"),
    };
    try {
      if (item) await tables.update("docs-relationships", item.id, values);
      else await tables.insert("docs-relationships", values);
    } catch (saveError) {
      throw new Error(isDenied(saveError) ? "Your Bifrost role cannot manage related items." : errorText(saveError));
    }
    onSaved(); onClose();
  }
  return <SearchDialog container={document.activeElement?.closest("dialog")} open onOpenChange={(open) => { if (!open) onClose(); }} title={item ? "Edit related item" : "Add related item"} description="Search for an item to link to this record." organizationScope={parentOrganizationId} excludedRecord={{ id: parentId, kind: sourceType.replaceAll("_", "-") }} onSelect={save} />;
}

function RelatedItem({ item, canManage, removing, onEdit, onRemove }: { item: Row; canManage: boolean; removing: boolean; onEdit: () => void; onRemove: () => void }) {
  const openRecord = useRecordDrawer();
  const entry = relatedRecordEntry(item.target_type);
  const id = typeof item.target_destination_id === "string" ? item.target_destination_id.trim() : "";
  const target = useNamedRecordReference(entry, id || undefined);
  const path = target.name ? relatedRecordPath(item.target_type, id) : null;
  const kind = entry?.singular ?? "Related record";
  const label = target.name ?? (target.loading ? `Loading ${kind.toLowerCase()}…` : target.denied ? `Restricted ${kind.toLowerCase()}` : `${kind} unavailable`);
  return <li aria-busy={target.loading}><Network size={16} aria-hidden="true" /><div><strong>{path ? <Link className="related-item__name" onClick={event => {
    if (!entry || !openRecord || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    openRecord({ kind: entry.kind, id });
  }} to={path} title={label}>{label}</Link> : <span className="related-item__unavailable" title={target.loading ? undefined : "The related record is restricted, archived, or no longer in IT Glue."}>{label}</span>}</strong><small>{[kind, asText(item.relationship_type, "related")].join(" · ")}</small></div>{canManage ? <><BfButton variant="ghost" aria-label={`Edit relationship to ${label}`} title="Edit relationship" icon={<Pencil size={15} />} onClick={onEdit} /><BfButton variant="ghost" className="is-destructive" aria-label={`Remove relationship to ${label}`} title="Remove relationship" disabled={removing} icon={<Trash2 size={15} />} onClick={onRemove} /></> : null}</li>;
}

function useRelationshipPanelState() {
  const [refreshKey, setRefreshKey] = useState(0); const [editor, setEditor] = useState<Row | "new" | null>(null); const [error, setError] = useState(""); const [removing, setRemoving] = useState(""); const [removalCandidate, setRemovalCandidate] = useState<Row | null>(null);
  return { refreshKey, setRefreshKey, editor, setEditor, error, setError, removing, setRemoving, removalCandidate, setRemovalCandidate };
}

function RelatedItems({ content = "", parentId, parentOrganizationId, sourceType, canManage, presentation, state, externalEditor = false }: { content?: string; parentId: string; parentOrganizationId: string; sourceType: string; canManage: boolean; presentation?: "card" | "panel"; state?: ReturnType<typeof useRelationshipPanelState>; externalEditor?: boolean }) {
  const { viewerId } = useDocsOrganizations();
  const localState = useRelationshipPanelState();
  const { refreshKey, setRefreshKey, editor, setEditor, error, setError, removing, setRemoving, removalCandidate, setRemovalCandidate } = state ?? localState;
  const related = useRelatedRows("docs-relationships", { source_destination_id: parentId }, refreshKey, parentOrganizationId);
  const references = useMemo(() => documentReferences(content), [content]);
  const inline = references.filter(value => !related.rows.some(item =>
    value === `${relatedRecordEntry(item.target_type)?.kind}:${item.target_destination_id}`));
  async function remove(item: Row) { setRemoving(item.id); setError(""); try { await tables.delete("docs-relationships", item.id); setRefreshKey((value) => value + 1); return true; } catch (removeError) { setError(isDenied(removeError) ? "Your Bifrost role cannot remove related items." : errorText(removeError)); return false; } finally { setRemoving(""); } }
  return <UtilityCard presentation={presentation} className="related-items" title="Related items" icon={<Link2 size={16} aria-hidden="true" />} actions={canManage ? <BfButton variant="ghost" aria-label="Add related item" title="Add related item" icon={<Plus size={15} />} onClick={() => setEditor("new")} /> : undefined}>{related.loading && !related.rows.length ? <p className="muted">Loading related items…</p> : related.error ? <BfAlert tone={isDenied(related.error) ? "warning" : "danger"} title={isDenied(related.error) ? "Related items are restricted" : "Related items could not load"}>{isDenied(related.error) ? "Your Bifrost role cannot view related-item mappings." : errorText(related.error)}</BfAlert> : related.rows.length || inline.length ? <ul aria-busy={related.loading}>{inline.map(value =>
    <li key={value}><RecordChip value={value} organizationId={parentOrganizationId} /></li>)}{related.rows.map((item) => <RelatedItem key={`${viewerId}:${item.id}:${item.target_type}:${item.target_destination_id}`} item={item} canManage={canManage} removing={removing === item.id} onEdit={() => setEditor(item)} onRemove={() => setRemovalCandidate(item)} />)}</ul> : <p className="muted">No related items yet.</p>}{error && <BfAlert tone="danger" title="Relationship action failed">{error}</BfAlert>}{editor && canManage && !externalEditor && <RelationshipEditor item={editor === "new" ? undefined : editor} parentId={parentId} parentOrganizationId={parentOrganizationId} sourceType={sourceType} onClose={() => setEditor(null)} onSaved={() => setRefreshKey((value) => value + 1)} />}{removalCandidate && <BfDialog open onOpenChange={(open) => { if (!open && removing !== removalCandidate.id) setRemovalCandidate(null); }} title="Remove related item?" description="This removes the relationship from Bifrost. Neither related record will be deleted." footer={<><BfButton variant="secondary" disabled={removing === removalCandidate.id} onClick={() => setRemovalCandidate(null)}>Cancel</BfButton><BfButton variant="danger" disabled={removing === removalCandidate.id} onClick={async () => { if (await remove(removalCandidate)) setRemovalCandidate(null); }}>{removing === removalCandidate.id ? "Removing" : "Remove relationship"}</BfButton></>}><p className="empty-copy">Remove the link to this {(relatedRecordEntry(removalCandidate.target_type)?.singular ?? "related item").toLowerCase()}?</p></BfDialog>}</UtilityCard>;
}

function ResourceDetail({ kind, isAdmin, canWrite, target, onDeleted }: { target?: RecordTarget; onDeleted?: () => void; kind: CatalogKind; isAdmin: boolean; canWrite: boolean }) {
  const { viewerId } = useDocsOrganizations();
  const itglueLinksEnabled = useDocsSettings().settings.itglueLinksEnabled;
  const params = useParams<{ id: string; orgId: string; typeId: string }>();
  const { id, orgId, typeId } = target ?? params;
  const detailHref = useHref(recordPath(kind, id ?? "", orgId, typeId));
  const navigate = useNavigate(); const entry = catalogEntry(kind); const [refreshKey, setRefreshKey] = useState(0); const [editOpen, setEditOpen] = useState(false); const [historyOpen, setHistoryOpen] = useState(false); const [deleteOpen, setDeleteOpen] = useState(false); const [publishOpen, setPublishOpen] = useState(false); const [actionError, setActionError] = useState(""); const [deleting, setDeleting] = useState(false); const [outline, setOutline] = useState<ReaderHeading[]>([]); const [copied, setCopied] = useState(false); const record = useRecord(entry.table, id, refreshKey, !editOpen, orgId); useEffect(() => { if (record.row && id && (!orgId || record.row.organization_id === orgId)) trackRecentRecord(viewerId, { id, kind, name: asText(record.row.name, `Untitled ${kind}`), organizationId: asText(record.row.organization_id, "") }); }, [record.row, id, kind, orgId, viewerId]); const publish = useWorkflowMutation("functions/authoring.py::docs_publish_draft"); const deleteDocument = useWorkflowMutation(documentMutationRefs.delete); const archiveDocument = useWorkflowMutation<BulkArchiveResult>(documentMutationRefs.bulkArchive);
  const { name: assetTypeName, icon: typeIcon, fields: typeFields } = useNamedRecordReference(kind === "flexible-assets" ? catalogEntry("flexible-asset-types") : null, kind === "flexible-assets" ? asText(record.row?.flexible_asset_type_id, typeId || "") : undefined);
  if (record.loading && !record.row) return <div className="route-state"><Loader2 className="spin" />Loading {lowerLabel(entry.singular)}…</div>;
  if (record.error) return <div className="route-state"><BfAlert tone={isDenied(record.error) ? "warning" : "danger"} title={isDenied(record.error) ? "Record access denied" : "Record could not load"}>{isDenied(record.error) ? "Your Bifrost role cannot view this record." : errorText(record.error)}</BfAlert></div>;
  if (!record.row) return <div className="route-state"><BfAlert tone="warning" title="Record not found">It may no longer be in your Bifrost scope or has not been migrated.</BfAlert></div>;
  if (orgId && record.row.organization_id !== orgId) return <div className="route-state"><BfAlert tone="warning" title="Record not found">This record is not in the selected Bifrost organization.</BfAlert></div>;
  const href = itglueLinksEnabled ? sourceUrl(record.row) : null; const isNativeDraft = kind === "documents" && String(record.row.source_system) === "bifrost" && String(record.row.status) === "draft"; const mayPublish = canPublishNativeDraft(canWrite && (!record.row.restricted || isAdmin), record.row.source_system, record.row.status);
  async function remove() { setDeleting(true); setActionError(""); try { if (kind === "documents") await deleteDocument.mutate({ document_id: record.row!.id }); else await tables.delete(entry.table, record.row!.id); if (onDeleted) onDeleted(); else navigate(catalogPath(kind, orgId ?? parentOrganizationId), { replace: true }); } catch (deleteError) { setActionError(isDenied(deleteError) ? "Your Bifrost role cannot delete this record." : errorText(deleteError)); setDeleting(false); } }
  async function publishDraft() { setActionError(""); try { await publish.mutate({ document_id: record.row!.id, confirmed: true }); setRefreshKey((value) => value + 1); setPublishOpen(false); } catch (publishError) { setActionError(errorText(publishError)); } }
  const parentOrganizationId = typeof record.row.organization_id === "string" ? record.row.organization_id.trim() : "";
  const canManageRecord = canWrite && (!record.row.restricted || isAdmin);
  const supportsEnabledState = ["locations", "flexible-assets"].includes(kind);
  const recordHeading = <section className="record-heading"><div>{kind !== "documents" && <p className="section-kicker">{entry.singular}</p>}<h1>{asText(record.row.name, `Untitled ${lowerLabel(entry.singular)}`)}</h1><div className="record-meta"><BfChip>{String(record.row.source_system) === "bifrost" ? "Bifrost authored" : "Imported"}</BfChip><span>Updated {timeLabel(record.row.source_updated_at ?? record.row.updated_at)}</span>{supportsEnabledState && record.row.is_enabled === false ? <BfChip tone="warning">Disabled</BfChip> : null}{record.row.archived ? <BfChip tone="warning">Archived</BfChip> : null}{isNativeDraft ? <BfChip tone="info">Draft</BfChip> : null}</div></div><div className="detail-actions">{canManageRecord && supportsEnabledState && <RecordEnabledAction key={`${kind}:${record.row.id}`} table={entry.table} recordKind={kind === "flexible-assets" ? kind : null} recordId={record.row.id} organizationId={parentOrganizationId} name={asText(record.row.name, entry.singular)} singular={entry.singular} enabled={record.row.is_enabled !== false} imported={record.row.source_system === "itglue"} disabled={editOpen || deleting} onUpdated={() => setRefreshKey(value => value + 1)} />}{href ? <a className={`bds-button bds-button--${kind === "documents" ? "ghost" : "secondary"}`} aria-label={entry.kind === "passwords" ? "Open in IT Glue" : "Open source"} title="Open source" href={href} target="_blank" rel="noreferrer"><span className="bds-button__icon" aria-hidden="true"><ExternalLink size={15} /></span><span>{kind === "documents" ? null : entry.kind === "passwords" ? "Open in IT Glue" : "Open source"}</span></a> : entry.kind === "passwords" ? <span className="source-unavailable">IT Glue link unavailable</span> : null}{canManageRecord && kind !== "passwords" && <BfButton variant={kind === "documents" ? "ghost" : "secondary"} aria-label="Edit" title="Edit" icon={<Pencil size={15} />} onClick={() => setEditOpen(true)}>{kind === "documents" ? null : "Edit"}</BfButton>}{mayPublish && <BfButton variant="ghost" aria-label="Publish draft" title="Publish draft" disabled={publish.loading} icon={publish.loading ? <Loader2 className="spin" size={15} /> : <Upload size={15} />} onClick={() => setPublishOpen(true)} />}{canManageRecord && kind !== "passwords" && <BfButton variant={kind === "documents" ? "ghost" : "danger"} className={kind === "documents" ? "is-destructive" : undefined} aria-label="Delete" title="Delete" icon={<Trash2 size={15} />} onClick={() => setDeleteOpen(true)}>{kind === "documents" ? null : "Delete"}</BfButton>}</div></section>;
  const backAction = <BfButton variant="ghost" className="back-button" icon={<ArrowLeft size={16} />} onClick={() => navigate(catalogPath(kind, orgId ?? parentOrganizationId))}>Back to browse</BfButton>;
  const updated = relativeTime(record.row.source_updated_at ?? record.row.updated_at);
  async function copyLink() { try { await navigator.clipboard.writeText(target ? new URL(detailHref, window.location.href).href : window.location.href.split("#")[0]); setCopied(true); window.setTimeout(() => setCopied(false), 1800); } catch { setActionError("The link could not be copied. Copy it from the address bar instead."); } }
  const RecordIcon = kind === "flexible-assets" ? assetIcon(typeIcon) : kindIcon(kind);
  const scopedOrg = orgId ?? parentOrganizationId;
  const recordName = asText(record.row.name, `Untitled ${lowerLabel(entry.singular)}`);
  const recordMenu = [
    { value: "copy", label: copied ? "Link copied" : "Copy link", icon: <Copy size={14} /> },
    ...(REVISION_KINDS.has(kind) ? [{ value: "history", label: "History", icon: <History size={14} /> }] : []),
    ...(href && kind !== "passwords" ? [{ value: "source", label: "Open in IT Glue", icon: <ExternalLink size={14} /> }] : []),
    ...(canManageRecord && kind !== "passwords" ? [{ value: "delete", label: `Delete ${lowerLabel(entry.singular)}`, icon: <Trash2 size={14} />, tone: "danger" as const, separatorBefore: true }] : []),
  ];
  const traits = record.row.traits as Record<string, unknown> | undefined;
  const inlineContent = kind === "flexible-assets"
    ? safeAssetFields(typeFields).filter(field => ["textbox", "richtext"].includes(field.type))
        .map(field => traits?.[field.key]).filter(value => typeof value === "string").join("\n")
    : ["locations", "domains", "ssl-certificates"].includes(kind) ? asText(record.row.notes, "") : "";
  const recordCrumbs = kind === "flexible-assets" ? [{ label: "Assets", to: `/org/${encodeURIComponent(scopedOrg)}/assets` }, ...(typeId ? [{ label: assetTypeName ?? "Asset type", to: `/org/${encodeURIComponent(scopedOrg)}/assets/${encodeURIComponent(typeId)}` }] : []), { label: recordName }] : [{ label: entry.label, to: catalogPath(kind, scopedOrg) }, { label: recordName }];
  const readerBody = <RecordLayout
    topbar={<>{!target && <RecordCrumbs items={recordCrumbs} />}<div className="wiki-doc__actions">
      {copied && <span className="wiki-doc__copied" role="status">Link copied</span>}
      {canManageRecord && supportsEnabledState && <RecordEnabledAction key={`${kind}:${record.row.id}`} table={entry.table} recordKind={kind === "flexible-assets" ? kind : null} recordId={record.row.id} organizationId={parentOrganizationId} name={recordName} singular={entry.singular} enabled={record.row.is_enabled !== false} imported={record.row.source_system === "itglue"} disabled={editOpen || deleting} onUpdated={() => setRefreshKey(value => value + 1)} />}
      {canManageRecord && kind !== "passwords" && <BfButton variant="secondary" icon={<Pencil size={15} />} onClick={() => setEditOpen(true)}>Edit</BfButton>}
      <BfActionMenu label={`More ${lowerLabel(entry.singular)} actions`} items={recordMenu} onSelect={(value) => { if (value === "copy") void copyLink(); else if (value === "history") setHistoryOpen(true); else if (value === "source" && href) window.open(href, "_blank", "noopener,noreferrer"); else if (value === "delete") setDeleteOpen(true); }} />
    </div></>}
    header={<><span className="record-sheet__icon"><RecordIcon aria-hidden="true" /></span><div className="record-sheet__heading"><p className="record-sheet__kind">{kind === "flexible-assets" && assetTypeName ? assetTypeName : entry.singular}</p><h1>{recordName}</h1><div className="wiki-doc__meta">
      <SourceBadge row={record.row} href={href} />
      {updated && <span className="wiki-doc__meta-item" title={updated.exact}><Clock3 aria-hidden="true" />Updated {updated.label}</span>}
      {supportsEnabledState && record.row.is_enabled === false ? <span className="wiki-doc__flag wiki-doc__flag--archived">Disabled</span> : null}
      {record.row.restricted ? <span className="wiki-doc__flag wiki-doc__flag--restricted"><Lock aria-hidden="true" />Restricted</span> : null}
      {record.row.archived ? <span className="wiki-doc__flag wiki-doc__flag--archived">Archived</span> : null}
    </div></div></>}
    notices={actionError ? <div className="wiki-doc__notice"><BfAlert tone="danger" title="Record action failed">{actionError}</BfAlert></div> : undefined}
    supporting={<><Attachments presentation="panel" record={record.row} parentType={attachmentParentTypes[kind] ?? "documents"} canAttach={Boolean(attachmentParentTypes[kind])} canManage={canWrite} isAdmin={isAdmin} /><RelatedItems presentation="panel" content={inlineContent} parentId={record.row.id} parentOrganizationId={parentOrganizationId} sourceType={kind.replace(/-/g, "_")} canManage={canManageRecord} /></>}
  ><Metadata entry={entry} row={record.row} canManage={canManageRecord} onChanged={() => setRefreshKey(value => value + 1)} /></RecordLayout>;
  const documentName = asText(record.row.name, "Untitled document");
  const documentContent = kind === "documents" ? asText(record.row.content, "") : "";
  const imported = String(record.row.source_system) !== "bifrost";
  const documentMenu = [
    { value: "copy", label: copied ? "Link copied" : "Copy link", icon: <Copy size={14} /> },
    { value: "history", label: "History", icon: <History size={14} /> },
    ...(href ? [{ value: "source", label: "Open in IT Glue", icon: <ExternalLink size={14} /> }] : []),
    { value: "print", label: "Print", icon: <Printer size={14} /> },
    ...(canManageRecord && !isNativeDraft ? [{ value: "archive", label: record.row.archived ? "Restore document" : "Archive document", icon: record.row.archived ? <ArchiveRestore size={14} /> : <Archive size={14} />, separatorBefore: true }] : []),
    ...(canManageRecord ? [{ value: "delete", label: "Delete document", icon: <Trash2 size={14} />, tone: "danger" as const, separatorBefore: isNativeDraft }] : []),
  ];
  async function toggleArchived() {
    const target = !record.row!.archived; setActionError("");
    try { await archiveDocument.mutate({ document_ids: [record.row!.id], archived: target }); setRefreshKey((value) => value + 1); }
    catch (archiveError) { setActionError(isDenied(archiveError) ? `Your Bifrost role cannot ${target ? "archive" : "restore"} this document.` : errorText(archiveError)); }
  }
  if (target && kind === "documents") {
    if (record.row.archived || record.row.is_enabled === false) return <p>Record unavailable</p>;
    return <article className="wiki-doc document-reader">
      <header className="wiki-doc__header">
        <h1 className="wiki-doc__title">{documentName}</h1>
        <div className="wiki-doc__meta">
          <SourceBadge row={record.row} href={href} />
          {updated && <span title={updated.exact}>Updated {updated.label}</span>}
          {record.row.status === "draft" && <span className="wiki-doc__flag wiki-doc__flag--draft">Draft</span>}
        </div>
      </header>
      <div className="wiki-doc__body">{!documentContent ? <p className="muted">This document has no content yet.</p>
        : looksLikeHtml(documentContent) ? <RichContent html={documentContent} title={documentName} organizationId={parentOrganizationId} authoredHtml={!imported} />
        : <DocumentBody content={documentContent} />}</div>
    </article>;
  }
  const documentReader = kind === "documents" ? <DocumentReaderLayout
    topbar={<><DocumentBreadcrumbs organizationId={parentOrganizationId} folderId={asText(record.row.folder_id, "")} /><div className="wiki-doc__actions">
      {copied && <span className="wiki-doc__copied" role="status">Link copied</span>}
      {mayPublish && <BfButton variant="secondary" disabled={publish.loading} icon={publish.loading ? <Loader2 className="spin" size={15} /> : <Upload size={15} />} onClick={() => setPublishOpen(true)}>Publish</BfButton>}
      {canManageRecord && <BfButton variant="secondary" icon={<Pencil size={15} />} onClick={() => setEditOpen(true)}>Edit</BfButton>}
      <BfActionMenu label="More document actions" items={documentMenu} onSelect={(value) => { if (value === "archive") void toggleArchived(); else if (value === "history") setHistoryOpen(true); else if (value === "copy") void copyLink(); else if (value === "source" && href) window.open(href, "_blank", "noopener,noreferrer"); else if (value === "print") window.print(); else if (value === "delete") setDeleteOpen(true); }} />
    </div></>}
    header={<><h1 className="wiki-doc__title">{documentName}</h1><div className="wiki-doc__meta">
      <SourceBadge row={record.row} href={href} />
      {updated && <span className="wiki-doc__meta-item" title={updated.exact}><Clock3 aria-hidden="true" />Updated {updated.label}</span>}
      {record.row.restricted ? <span className="wiki-doc__flag wiki-doc__flag--restricted"><Lock aria-hidden="true" />Restricted</span> : null}
      {!record.row.archived && record.row.status === "published" ? <span className="wiki-doc__flag">Published</span> : null}
      {!record.row.archived && record.row.status === "draft" ? <span className="wiki-doc__flag wiki-doc__flag--draft">Draft</span> : null}
      {record.row.archived ? <span className="wiki-doc__flag wiki-doc__flag--archived">Archived</span> : null}
    </div></>}
    details={<DocumentDetails row={record.row} />}
    notices={<>{isNativeDraft && !mayPublish && <div className="wiki-doc__notice"><BfAlert tone="info" title="Publishing requires Bifrost Docs Editor access">An Editor or Administrator can publish this draft.</BfAlert></div>}{actionError && <div className="wiki-doc__notice"><BfAlert tone="danger" title="Document action failed">{actionError}</BfAlert></div>}</>}
    body={!documentContent ? <p className="muted">This document has no content yet.</p> : looksLikeHtml(documentContent) ? <RichContent key={`${viewerId}:${record.row.id}`} html={documentContent} title={documentName} organizationId={parentOrganizationId} authoredHtml={!imported} onHeadings={setOutline} /> : <DocumentBody content={documentContent} />}
    outline={outline}
    supporting={<><Attachments presentation="panel" record={record.row} parentType="documents" canAttach canManage={canWrite} isAdmin={isAdmin} /><RelatedItems presentation="panel" parentId={record.row.id} parentOrganizationId={parentOrganizationId} sourceType="documents" content={documentContent} canManage={canManageRecord} /></>}
  /> : null;
  return <div className={`docs-page detail-page${kind === "documents" ? " document-reader" : ""}`}>
    {kind === "documents" ? (editOpen && canManageRecord ? <DocumentEditMode key={record.row.id} row={record.row} onClose={() => { setEditOpen(false); setRefreshKey((value) => value + 1); }} onSaved={() => setRefreshKey((value) => value + 1)} /> : documentReader) : readerBody}
    {historyOpen && <RevisionHistory kind={kind} recordId={record.row.id} name={asText(record.row.name, entry.singular)} canRestore={canManageRecord} onClose={() => setHistoryOpen(false)} onRestored={() => setRefreshKey((value) => value + 1)} />}
    {canManageRecord && editOpen && kind !== "documents" && <RecordEditor entry={entry} row={record.row} onClose={() => { setEditOpen(false); setRefreshKey((value) => value + 1); }} onSaved={() => setRefreshKey((value) => value + 1)} />}{deleteOpen && <BfDialog open onOpenChange={(open) => { if (!open && !deleting) setDeleteOpen(false); }} title={`Delete ${entry.singular}?`} description={record.row.source_system === "itglue" ? "This removes the Bifrost record. The next successful source migration may recreate a mapped record if it still exists in IT Glue." : "This removes the record from Bifrost Docs."} footer={<><BfButton variant="secondary" disabled={deleting} onClick={() => setDeleteOpen(false)}>Cancel</BfButton><BfButton variant="danger" disabled={deleting} onClick={remove}>{deleting ? "Deleting" : "Delete record"}</BfButton></>}><p className="empty-copy">Delete {asText(record.row.name, entry.singular)}?</p></BfDialog>}{publishOpen && <BfDialog open onOpenChange={(open) => { if (!open && !publish.loading) setPublishOpen(false); }} title="Publish draft?" description="Publishing makes this Bifrost-authored draft available as a document in Bifrost." footer={<><BfButton variant="secondary" disabled={publish.loading} onClick={() => setPublishOpen(false)}>Cancel</BfButton><BfButton disabled={publish.loading} icon={publish.loading ? <Loader2 className="spin" size={15} /> : <Upload size={15} />} onClick={publishDraft}>{publish.loading ? "Publishing" : "Publish draft"}</BfButton></>}><p className="empty-copy">Publish {asText(record.row.name, "this draft")}?</p></BfDialog>}</div>;
}

function AdminMigration() {
  const [organizationSelectionTouched, setOrganizationSelectionTouched] = useState(false);
  const [mode, setMode] = useState<MigrationMode>("proof"); const [organizationIds, setOrganizationIds] = useState<string[]>([]); const [resourceTypes, setResourceTypes] = useState<string[]>([]); const [confirmOpen, setConfirmOpen] = useState(false); const [runId, setRunId] = useState(""); const [notice, setNotice] = useState(""); const [failure, setFailure] = useState("");
  const preflight = useWorkflowQuery<MigrationPreflight>(PREFLIGHT_REF); const status = useWorkflowQuery<MigrationStatus>(STATUS_REF, { run_id: runId || null }); const start = useWorkflowMutation<{ run_id: string }>(START_REF); const resume = useWorkflowMutation(RESUME_REF); const retry = useWorkflowMutation(RETRY_REF); const cancel = useWorkflowMutation(CANCEL_REF);
  const organizations = preflight.data?.organizations ?? []; const organizationOptions: BfComboboxOption[] = organizations.map((item) => ({ value: item.bifrost_organization_id, label: item.bifrost_organization_name || item.bifrost_organization_id, description: [item.itglue_organization_name || "Mapped IT Glue organization", ...(item.merged_itglue_organizations ?? []).map((source) => source.name || source.id)].join(" + ") })); const resourceOptions = (preflight.data?.resource_types ?? []).map((value) => ({ value, label: resourceLabels[value] ?? value })); const selectionError = mode === "proof" && organizationIds.length !== 1 ? "A proof run requires exactly one mapped Bifrost organization." : ""; const ready = organizationIds.length > 0 && resourceTypes.length > 0 && !selectionError && !preflight.loading && !preflight.error; const run = status.data?.run; const currentRunId = run?.id || runId; const working = start.loading || resume.loading || retry.loading || cancel.loading;
  const runOptions: BfComboboxOption[] = (status.data?.runs ?? []).map((item) => ({
    value: item.id,
    label: `${item.mode[0].toUpperCase() + item.mode.slice(1)} · ${item.organization_count} organization${item.organization_count === 1 ? "" : "s"} · ${timeLabel(item.started_at)}`,
    description: `${item.resource_count} resource type${item.resource_count === 1 ? "" : "s"} · ${item.recovery_status && item.recovery_status !== "idle" ? `File recovery ${item.recovery_status.replaceAll("_", " ")}` : item.status.replaceAll("_", " ")}`,
    keywords: [item.id],
  }));
  function begin(event: FormEvent) { event.preventDefault(); setFailure(""); setNotice(""); if (ready) setConfirmOpen(true); }
  async function startRun() { setConfirmOpen(false); try { const result = await start.mutate({ bifrost_organization_ids: organizationIds, resource_types: resourceTypes, mode }); setRunId(result.run_id); setNotice(`${mode === "proof" ? "Proof" : "Migration"} run queued. Password values are never included.`); await status.refresh({ run_id: result.run_id }); } catch (error) { setFailure(errorText(error)); } }
  async function runAction(action: "resume" | "retry" | "cancel") { if (!currentRunId) return; setFailure(""); try { const mutation = action === "resume" ? resume : action === "retry" ? retry : cancel; await mutation.mutate({ run_id: currentRunId }); setNotice(`${action[0].toUpperCase() + action.slice(1)} requested.`); await status.refresh({ run_id: currentRunId }); } catch (error) { setFailure(errorText(error)); } }
  const failureColumns: BfDataColumn<MigrationStatus["failures"][number]>[] = [{ id: "resource", header: "Resource", accessor: (row) => `${asText(row.resource_type)} · ${asText(row.source_id)}` }, { id: "error", header: "Error", accessor: (row) => asText(row.error_message) }]; const findingColumns: BfDataColumn<MigrationStatus["findings"][number]>[] = [{ id: "resource", header: "Resource", accessor: (row) => `${asText(row.resource_type)} · ${asText(row.source_id)}` }, { id: "finding", header: "Finding", accessor: (row) => asText(row.detail) }];
  return <div className="docs-page"><section className="page-heading"><div><p className="section-kicker">Administrator area</p><h1>IT Glue migration</h1><p>Move mapped IT Glue documentation into Bifrost. This is a one-way import; Bifrost never writes back to IT Glue.</p></div></section>{preflight.error ? <BfAlert tone="danger" title="Migration setup is unavailable">{errorText(preflight.error)}</BfAlert> : null}{!preflight.loading && !preflight.error && !organizations.length ? <BfAlert tone="warning" title="No mapped organizations">Create IT Glue Integration mappings before starting a migration.</BfAlert> : null}<div className="migration-layout"><section className="operation-panel"><div className="panel-heading"><div><p className="section-kicker">1. Define scope</p><h2>Start a migration</h2></div><RefreshCw size={19} aria-hidden="true" /></div><form onSubmit={begin}><BfRadioGroup label="Migration mode" value={mode} onChange={(value) => { setMode(value as MigrationMode); if (value === "proof" && organizationIds.length > 1) setOrganizationIds(organizationIds.slice(0, 1)); }} options={[{ value: "proof", label: "Proof — import one mapped organization to validate the path" }, { value: "bulk", label: "Bulk — sync selected source records and confirmed deletions" }, { value: "delta", label: "Delta — upsert records changed or missing since the prior migration" }, { value: "reconcile", label: "Reconcile — run delta and report destination drift" }]} /><BfMultiSelect label="Mapped Bifrost organizations" hint={mode === "proof" && !organizationIds.length ? "Select one mapped organization for a proof run." : "Only organizations with an IT Glue Integration mapping are shown."} error={organizationSelectionTouched ? selectionError || undefined : undefined} options={organizationOptions} value={organizationIds} onValueChange={(values) => { setOrganizationSelectionTouched(true); setOrganizationIds(values); }} loading={preflight.loading} disabled={Boolean(preflight.error) || !organizations.length} maxSelections={mode === "proof" ? 1 : undefined} showBulkActions={mode !== "proof"} emptyText="No mapped Bifrost organizations are available." /><BfMultiSelect label="Resource types" hint="Password values are excluded in every migration mode." options={resourceOptions} value={resourceTypes} onValueChange={setResourceTypes} loading={preflight.loading} disabled={Boolean(preflight.error)} showBulkActions /><BfButton type="submit" disabled={!ready || working} icon={start.loading ? <Loader2 className="spin" size={16} /> : <Play size={16} />}>Review and start</BfButton></form></section><section className="operation-panel run-panel"><div className="panel-heading"><div><p className="section-kicker">2. Observe and recover</p><h2>Current run</h2></div><BfButton variant="ghost" icon={<RefreshCw className={status.loading ? "spin" : ""} size={16} />} onClick={() => status.refresh({ run_id: currentRunId || null })}>Refresh</BfButton></div><BfCombobox label="Migration run" hint="Active migration or file recovery is shown first by default. Select a recent run to view its progress." options={runOptions} value={currentRunId} loading={status.loading && !run} disabled={!runOptions.length} emptyText="No recent migration runs." onValueChange={(value) => { setRunId(value); setNotice(""); setFailure(""); void status.refresh({ run_id: value }); }} />{status.error ? <BfAlert tone="danger" title="Run status could not load">{errorText(status.error)}</BfAlert> : null}{!status.loading && !run ? <p className="empty-copy">No migration run exists yet.</p> : null}{run ? <div className="run-summary"><div className="run-status"><BfChip tone={statusTone(run.status)}>{run.status}</BfChip><code>{run.id}</code></div><dl className="run-facts"><div><dt>Mode</dt><dd>{run.mode}</dd></div><div><dt>Phase</dt><dd>{run.status === "running" && run.phase === "complete" ? "Checking saved progress" : resourceLabels[run.phase] ?? run.phase}</dd></div><div><dt>Started</dt><dd>{timeLabel(run.started_at)}</dd></div><div><dt>Checkpoint</dt><dd>{timeLabel(run.last_checkpoint_at)}</dd></div></dl><div className="count-grid">{Object.entries(status.data?.counts ?? {}).map(([key, value]) => <div key={key}><strong>{value}</strong><span>{key.replaceAll("_", " ")}</span></div>)}</div>{run.last_error ? <BfAlert tone="danger" title="Run interrupted">{run.last_error}</BfAlert> : null}<div className="run-actions"><BfButton variant="secondary" disabled={working || !["interrupted", "cancelled"].includes(run.status)} icon={<Play size={15} />} onClick={() => runAction("resume")}>Resume</BfButton><BfButton variant="secondary" disabled={working || run.status !== "completed_with_errors"} icon={<RotateCcw size={15} />} onClick={() => runAction("retry")}>Retry failures</BfButton><BfButton variant="danger" disabled={working || !["queued", "running"].includes(run.status)} icon={<XCircle size={15} />} onClick={() => runAction("cancel")}>Cancel</BfButton></div></div> : null}{run ? <ExportRecoveryPanel runId={run.id} migrationStatus={run.status} /> : null}</section></div>{notice ? <BfAlert tone="success" title="Migration update">{notice}</BfAlert> : null}{failure ? <BfAlert tone="danger" title="Migration action failed">{failure}</BfAlert> : null}{status.data?.failures.length ? <section className="operation-panel findings"><h2>Recent failures</h2><BfDataTable rows={status.data.failures} columns={failureColumns} getRowId={(row) => row.id} ariaLabel="Recent migration failures" /></section> : null}{status.data?.findings.length ? <section className="operation-panel findings"><h2>Reconciliation findings</h2><BfDataTable rows={status.data.findings} columns={findingColumns} getRowId={(row) => row.id} ariaLabel="Reconciliation findings" /></section> : null}<BfDialog open={confirmOpen} onOpenChange={setConfirmOpen} title="Start this migration?" description="Review the scope before Bifrost queues the one-way IT Glue import." footer={<><BfButton variant="secondary" onClick={() => setConfirmOpen(false)}>Back</BfButton><BfButton onClick={startRun} icon={<CheckCircle2 size={16} />}>Start {mode} run</BfButton></>}><dl className="confirmation-list"><div><dt>Organizations</dt><dd>{organizationIds.length}</dd></div><div><dt>Resources</dt><dd>{resourceTypes.map((item) => resourceLabels[item] ?? item).join(", ")}</dd></div><div><dt>Write behavior</dt><dd>Creates and updates Bifrost copies, then removes source-owned records confirmed deleted from IT Glue. IT Glue remains unchanged.</dd></div><div><dt>Password values</dt><dd>Never included</dd></div></dl></BfDialog></div>;
}

function AdministrationAccessDenied() { return <div className="route-state"><BfAlert tone="warning" title="Administrator access required">Administration is available to Bifrost Docs Administrators. You can still browse documentation.</BfAlert></div>; }
/** Cross-organization administration is for provider staff; customer administrators get their own exports, runbooks and audit trail. */
function ProviderOnly({ children }: { children: React.ReactNode }) {
  const { isProvider, settled } = useDocsOrganizations();
  if (!settled) return <div className="route-state"><Loader2 className="spin" />Verifying access…</div>;
  return isProvider ? <>{children}</> : <div className="route-state"><BfAlert tone="warning" title="Provider access required">This area is managed by your service provider. You can still browse documentation, export your organization and view its audit trail.</BfAlert></div>;
}
function AccessDenied() { return <div className="route-state"><BfAlert tone="warning" title="Administrator access required">Migration controls are unavailable for your role. You can still browse documentation.</BfAlert></div>; }
function WriteAccessDenied() { return <div className="route-state"><BfAlert tone="warning" title="Editor access required">Creating and editing records requires Bifrost Docs Editor or Administrator access. You can still browse documentation.</BfAlert></div>; }
function useLegacyConfigurationRedirect() {
  const location = useLocation();
  const navigate = useNavigate();
  useEffect(() => {
    const target = legacyConfigurationPath(location.pathname);
    if (!target) return;
    const [pathname, query] = target.split("?");
    const params = new URLSearchParams(location.search);
    new URLSearchParams(query).forEach((value, key) => params.set(key, value));
    navigate({ pathname, search: params.toString(), hash: location.hash }, { replace: true });
  }, [location.pathname, location.search, location.hash, navigate]);
}

export default function App() {
  useLegacyConfigurationRedirect();
  const { authedFetch } = useBifrostContext(); const [viewer, setViewer] = useState<Viewer | null>(null); const [viewerError, setViewerError] = useState("");
  useEffect(() => { let active = true; authedFetch("/api/auth/me").then(async (response) => { if (!response.ok) throw new Error(`Unable to verify administrator access (${response.status}).`); return response.json() as Promise<Viewer>; }).then((value) => { if (active) setViewer(value); }).catch((error) => { if (active) setViewerError(errorText(error)); }); return () => { active = false; }; }, [authedFetch]);
  const isAdmin = Boolean(viewer?.is_superuser || viewer?.roles?.includes(ADMIN_ROLE)); const canWrite = Boolean(isAdmin || viewer?.roles?.includes(EDITOR_ROLE));
  const adminOnly = (element: React.ReactNode) => viewerError ? <div className="route-state"><BfAlert tone="danger" title="Administrator access could not be verified">{viewerError}</BfAlert></div> : viewer === null ? <div className="route-state"><Loader2 className="spin" />Verifying administrator access…</div> : isAdmin ? element : <AdministrationAccessDenied />;
  return <DocsUpgradeGate><AppShell isAdmin={isAdmin} viewer={viewer}><RecordDrawers render={(target, close) =>
    <ResourceDetail kind={target.kind} target={target} onDeleted={close} isAdmin={isAdmin} canWrite={canWrite} />
  }><Routes><Route path="/" element={<DashboardPage />} /><Route path="/browse" element={<BrowseCatalog canWrite={canWrite} isAdmin={isAdmin} />} /><Route element={<DocumentsLayout isAdmin={isAdmin} canWrite={canWrite} />}><Route path="/documents/new" element={canWrite ? <NewDocument /> : <WriteAccessDenied />} /><Route path="/documents/:id" element={<ResourceDetail kind="documents" isAdmin={isAdmin} canWrite={canWrite} />} /><Route path="/org/:orgId/documents" element={<BrowseCatalog canWrite={canWrite} isAdmin={isAdmin} forcedKind="documents" withinWorkspace />} /><Route path="/org/:orgId/documents/new" element={canWrite ? <NewDocument /> : <WriteAccessDenied />} /><Route path="/org/:orgId/documents/:id" element={<ResourceDetail kind="documents" isAdmin={isAdmin} canWrite={canWrite} />} /></Route>{catalogEntries.filter((entry) => entry.kind !== "documents").map((entry) => <Route key={entry.kind} path={`/${entry.kind}/:id`} element={<ResourceDetail kind={entry.kind} isAdmin={isAdmin} canWrite={canWrite} />} />)}<Route path="/org/:orgId" element={<OrgHomePage />} /><Route path="/org/:orgId/racks" element={<RacksPage canWrite={canWrite} />} /><Route path="/org/:orgId/racks/:id" element={<RackPage canWrite={canWrite} />} /><Route path="/org/:orgId/rack-devices/:id" element={<RackDeviceRedirect />} /><Route path="/global/racks" element={<RacksPage canWrite={false} />} /><Route path="/org/:orgId/browse" element={<BrowseCatalog canWrite={canWrite} isAdmin={isAdmin} />} />{catalogEntries.filter((entry) => entry.kind !== "flexible-assets" && entry.kind !== "documents").map((entry) => <Route key={`scoped-list-${entry.kind}`} path={`/org/:orgId/${entry.kind}`} element={<BrowseCatalog canWrite={canWrite} isAdmin={isAdmin} forcedKind={entry.kind} />} />)}{catalogEntries.filter((entry) => entry.kind !== "documents").map((entry) => <Route key={`scoped-${entry.kind}`} path={`/org/:orgId/${entry.kind}/:id`} element={<ResourceDetail kind={entry.kind} isAdmin={isAdmin} canWrite={canWrite} />} />)}<Route path="/org/:orgId/assets" element={<BrowseCatalog canWrite={canWrite} isAdmin={isAdmin} forcedKind="flexible-assets" />} /><Route path="/org/:orgId/assets/:typeId" element={<BrowseCatalog canWrite={canWrite} isAdmin={isAdmin} forcedKind="flexible-assets" />} /><Route path="/org/:orgId/assets/:typeId/:id" element={<ResourceDetail kind="flexible-assets" isAdmin={isAdmin} canWrite={canWrite} />} /><Route path={ADMINISTRATION_PATH} element={viewerError ? <div className="route-state"><BfAlert tone="danger" title="Administrator access could not be verified">{viewerError}</BfAlert></div> : viewer === null ? <div className="route-state"><Loader2 className="spin" />Verifying administrator access…</div> : isAdmin ? <AdministrationPage /> : <AdministrationAccessDenied />} /><Route path="/migration" element={viewerError ? <div className="route-state"><BfAlert tone="danger" title="Administrator access could not be verified">{viewerError}</BfAlert></div> : viewer === null ? <div className="route-state"><Loader2 className="spin" />Verifying administrator access…</div> : isAdmin ? <ProviderOnly><AdminMigration /></ProviderOnly> : <AccessDenied />} /><Route path={RUNBOOK_PATH} element={<RunbookPage />} /><Route path="/org/:orgId/runbook" element={<RunbookPage />} /><Route path={EXPORTS_PATH} element={viewerError ? <div className="route-state"><BfAlert tone="danger" title="Administrator access could not be verified">{viewerError}</BfAlert></div> : viewer === null ? <div className="route-state"><Loader2 className="spin" />Verifying administrator access…</div> : isAdmin ? <ExportsPage /> : <AdministrationAccessDenied />} /><Route path="/audit-trail" element={adminOnly(<AuditTrailPage />)} /><Route path="/org/:orgId/audit-trail" element={adminOnly(<AuditTrailPage />)} /><Route path="/global/audit-trail" element={adminOnly(<ProviderOnly><AuditTrailPage global /></ProviderOnly>)} /><Route path="/global" element={<GlobalPage />} /><Route path="/global/:kind" element={<GlobalCatalogRoute canWrite={canWrite} isAdmin={isAdmin} />} /><Route path="/global/assets/:typeId" element={<GlobalCatalogRoute canWrite={canWrite} isAdmin={isAdmin} />} /><Route path="/organizations" element={<OrganizationsPage />} /><Route path="/settings/*" element={<ProviderOnly><SettingsRoutes isAdmin={isAdmin} isPlatformAdmin={Boolean(viewer?.is_superuser)} /></ProviderOnly>} /><Route path="/configuration-taxonomy" element={<Navigate replace to="/settings/custom-asset-types" />} /><Route path="/personal" element={<Navigate replace to="/settings" />} /><Route path="/personal/*" element={<Navigate replace to="/settings" />} /><Route path="/admin" element={<Navigate replace to="/settings" />} /><Route path="/admin/*" element={<Navigate replace to="/settings" />} /><Route path="*" element={<Navigate replace to="/" />} /></Routes></RecordDrawers></AppShell></DocsUpgradeGate>;
}
