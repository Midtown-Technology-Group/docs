import { JobDrawer } from "@/components/JobDrawer";
import { useCallback, useEffect, useRef, useState } from "react";
import { Download, Play, RefreshCw, RotateCcw, Trash2 } from "lucide-react";
import { useWorkflowMutation } from "@/lib/data";
import { BfAlert } from "@/components/bifrost/BfAlert";
import { BfButton } from "@/components/bifrost/BfButton";
import { BfChip } from "@/components/bifrost/BfChip";
import { BfDataTable, type BfDataColumn } from "@/components/bifrost/BfDataTable";
import { BfDialog } from "@/components/bifrost/BfDialog";
import { BfSelect } from "@/components/bifrost/BfSelect";
import { expiresLabel, RETENTION_DEFAULT_DAYS, RETENTION_OPTIONS } from "@/lib/retention";
import { BfMultiSelect } from "@/components/bifrost/BfCombobox";
import { BfCheckbox, BfSwitch } from "@/components/bifrost/BfSelection";
import { useDocsOrganizations } from "@/components/layout/useDocsOrganizations";

export const EXPORTS_PATH = "/exports";
export const exportWorkflowRefs = {
  start: "functions/exports.py::docs_export_start",
  list: "functions/exports.py::docs_export_list",
  download: "functions/exports.py::docs_export_download",
  resume: "functions/exports.py::docs_export_resume",
  remove: "functions/exports.py::docs_export_delete",
} as const;

export type ExportKind = "documents" | "document_folders" | "locations" | "passwords" | "password_folders" | "domains" | "ssl_certificates" | "flexible_asset_types" | "flexible_assets" | "racks" | "rack_devices" | "rack_cables" | "attachments";
export const EXPORT_KIND_LABELS: Record<ExportKind, string> = {
  documents: "Documents (with HTML content)",
  document_folders: "Document folders",
  locations: "Locations",
  passwords: "Password metadata",
  password_folders: "Password folders",
  domains: "Domains",
  ssl_certificates: "SSL certificates",
  flexible_asset_types: "Asset types",
  flexible_assets: "Assets",
  racks: "Racks",
  rack_devices: "Rack equipment",
  rack_cables: "Rack cables",
  attachments: "Attachments and images",
};
const ALL_KINDS = Object.keys(EXPORT_KIND_LABELS) as ExportKind[];
const ACTIVE = new Set(["queued", "running", "assembling"]);
const POLL_MS = 5000;

export type ExportJob = {
  id: string;
  organization_ids: string[];
  organization_names?: string[] | null;
  kinds: ExportKind[];
  include_passwords: boolean;
  status: string;
  counts?: Record<string, Record<string, number>> | null;
  files_included?: number | null;
  files_skipped?: number | null;
  file_name?: string | null;
  size_bytes?: number | null;
  requested_by_name?: string | null;
  created_at?: string | null;
  completed_at?: string | null;
  error?: string | null;
  downloadable: boolean;
  expires_at?: string | null;
  retention_days?: number | null;
};
type ExportList = { exports: ExportJob[]; kinds?: ExportKind[]; can_include_passwords?: boolean };

const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);
function timeLabel(value: unknown) {
  if (typeof value !== "string" || !value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? value : new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }).format(date);
}
function sizeLabel(value: unknown) {
  if (typeof value !== "number" || value < 0) return "—";
  if (value < 1024) return `${value} B`;
  return value < 1024 ** 2 ? `${(value / 1024).toFixed(1)} KB` : `${(value / 1024 ** 2).toFixed(1)} MB`;
}
function recordTotal(job: ExportJob) {
  return Object.values(job.counts ?? {}).reduce((sum, kinds) => sum + Object.values(kinds ?? {}).reduce((inner, count) => inner + (Number(count) || 0), 0), 0);
}
function statusTone(status: string): "neutral" | "success" | "warning" | "danger" | "info" {
  if (status === "completed") return "success";
  if (status === "failed") return "danger";
  if (status === "cancelled") return "warning";
  return ACTIVE.has(status) ? "info" : "neutral";
}
const statusLabel = (status: string) => ({ queued: "Queued", running: "Exporting records", assembling: "Building zip", completed: "Ready", failed: "Failed", cancelled: "Cancelled" } as Record<string, string>)[status] ?? status;

/** One warning for every export, whoever starts it. */
export const EXPORT_WARNING = "The zip contains your documentation in readable form. Anyone who gets the file can read it, so store it securely and delete your copy when you no longer need it. Bifrost deletes its copy when the download expires.";

export function ExportsPage() {
  const { organizations, organizationId, loading: organizationsLoading, mode } = useDocsOrganizations();
  const start = useWorkflowMutation<ExportJob>(exportWorkflowRefs.start);
  const list = useWorkflowMutation<ExportList>(exportWorkflowRefs.list);
  const download = useWorkflowMutation<{ url: string; file_name?: string }>(exportWorkflowRefs.download);
  const resume = useWorkflowMutation(exportWorkflowRefs.resume);
  const remove = useWorkflowMutation(exportWorkflowRefs.remove);
  const listRef = useRef(list.mutate); listRef.current = list.mutate;
  const [organizationIds, setOrganizationIds] = useState<string[]>([]);
  const [kinds, setKinds] = useState<ExportKind[]>(ALL_KINDS);
  const [includePasswords, setIncludePasswords] = useState(false);
  const [retentionDays, setRetentionDays] = useState(String(RETENTION_DEFAULT_DAYS));
  const [selectedId, setSelectedId] = useState("");
  const [jobs, setJobs] = useState<ExportJob[]>([]);
  const [canIncludePasswords, setCanIncludePasswords] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState("");
  const [confirmDelete, setConfirmDelete] = useState<ExportJob | null>(null);
  const [confirmStart, setConfirmStart] = useState(false);
  const fixed = mode.kind === "fixed" || organizations.length === 1;
  const names = new Map(organizations.map((organization) => [organization.id, organization.name]));

  const refresh = useCallback(async () => {
    try {
      const result = await listRef.current({});
      setJobs(Array.isArray(result?.exports) ? result.exports : []);
      setCanIncludePasswords(result?.can_include_passwords === true);
      setError("");
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);
  const selected = jobs.find(job => job.id === selectedId);
  const active = jobs.some((job) => ACTIVE.has(job.status));
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => { void refresh(); }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [active, refresh]);
  useEffect(() => {
    if (organizationIds.length || !organizations.length) return;
    const initial = organizationId && organizations.some((organization) => organization.id === organizationId) ? organizationId : fixed ? organizations[0].id : "";
    if (initial) setOrganizationIds([initial]);
  }, [organizations, organizationId, fixed, organizationIds.length]);

  function toggleKind(kind: ExportKind, checked: boolean) {
    setKinds((current) => checked ? ALL_KINDS.filter((candidate) => candidate === kind || current.includes(candidate)) : current.filter((candidate) => candidate !== kind));
    if (kind === "passwords" && !checked) setIncludePasswords(false);
  }

  async function startExport() {
    setConfirmStart(false);
    setError(""); setNotice(""); setBusy("start");
    try {
      await start.mutate({ organization_ids: organizationIds, kinds, include_passwords: includePasswords && canIncludePasswords, retention_days: Number(retentionDays) });
      setNotice(`Export started for ${organizationIds.length} ${organizationIds.length === 1 ? "organization" : "organizations"}. It continues in the background; this list updates as it runs.`);
      await refresh();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy("");
    }
  }

  async function act(job: ExportJob, action: "download" | "resume" | "delete") {
    setError(""); setNotice(""); setBusy(`${action}:${job.id}`);
    try {
      if (action === "download") {
        const result = await download.mutate({ export_id: job.id });
        const link = document.createElement("a");
        link.href = result.url; link.download = result.file_name || job.file_name || "bifrost-docs-export.zip"; link.rel = "noopener";
        document.body.append(link); link.click(); link.remove();
      } else if (action === "resume") {
        await resume.mutate({ export_id: job.id });
      } else {
        await remove.mutate({ export_id: job.id });
        setConfirmDelete(null);
      }
      if (action !== "download") await refresh();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy("");
    }
  }

  const columns: BfDataColumn<ExportJob>[] = [
    { id: "organizations", header: "Organizations", cell: (job) => (job.organization_names?.length ? job.organization_names : job.organization_ids.map((id) => names.get(id) ?? id)).join(", "), clampLines: 3 },
    { id: "status", header: "Status", cell: (job) => <span className="grid gap-1"><BfChip tone={statusTone(job.status)}>{statusLabel(job.status)}</BfChip>{job.error && <small className="text-xs text-muted-foreground">{job.error}</small>}{job.include_passwords && <small className="text-xs">Includes password values</small>}</span> },
    { id: "records", header: "Records", align: "end", cell: (job) => `${recordTotal(job).toLocaleString()} records · ${(job.files_included ?? 0).toLocaleString()} files` },
    { id: "requested", header: "Requested", cell: (job) => `${timeLabel(job.created_at)}${job.requested_by_name ? ` by ${job.requested_by_name}` : ""}` },
    { id: "size", header: "Size", align: "end", cell: (job) => sizeLabel(job.size_bytes) },
    { id: "expires", header: "Expires", cell: (job) => job.status === "completed" ? <span title={timeLabel(job.expires_at)}>{expiresLabel(job.expires_at)}</span> : "—" },
    { id: "actions", header: "Actions", cell: (job) => <span className="flex flex-wrap gap-2">
      {job.downloadable && <BfButton variant="secondary" icon={<Download size={15} />} disabled={Boolean(busy)} onClick={() => void act(job, "download")} aria-label={`Download export ${job.id}`}>Download</BfButton>}
      {job.status === "failed" && <BfButton variant="secondary" icon={<RotateCcw size={15} />} disabled={Boolean(busy)} onClick={() => void act(job, "resume")}>Resume</BfButton>}
      <BfButton variant="ghost" icon={<Trash2 size={15} />} disabled={Boolean(busy)} onClick={() => setConfirmDelete(job)} aria-label={`Delete export ${job.id}`}>{ACTIVE.has(job.status) ? "Cancel" : "Delete"}</BfButton>
    </span> },
  ];

  return <div className="docs-page exports-page">
    <section className="page-heading"><div><p className="section-kicker">Administration</p><h1>Exports</h1><p>Download organization documentation as a zip of CSV files, document HTML, attachments, and a manifest.</p></div></section>
    <div className="grid gap-6">
      <section className="grid gap-4 max-w-3xl" aria-labelledby="new-export-heading">
        <h2 id="new-export-heading" className="text-lg font-semibold">New export</h2>
        <BfMultiSelect label="Organizations" value={organizationIds} onValueChange={setOrganizationIds} loading={organizationsLoading} disabled={fixed && organizationIds.length > 0}
          placeholder="Choose organizations" searchPlaceholder="Search organizations" maxDisplayedItems={3}
          options={organizations.map((organization) => ({ value: organization.id, label: organization.name }))}
          hint={fixed ? "You can export your own organization." : "Each organization gets its own folder in the zip."} />
        <fieldset className="grid gap-2 sm:grid-cols-2">
          <legend className="mb-2 text-sm font-semibold">Include</legend>
          {ALL_KINDS.map((kind) => <BfCheckbox key={kind} checked={kinds.includes(kind)} onChange={(checked) => toggleKind(kind, checked)}>{EXPORT_KIND_LABELS[kind]}</BfCheckbox>)}
        </fieldset>
        <p className="text-sm text-muted-foreground">{includePasswords && canIncludePasswords ? "Password values are included." : "Password values are excluded."} Records you cannot see in Docs are not exported. Attachments over 10 MB, or beyond 50 MB per export, are listed in attachments.csv without their files.</p>
        {canIncludePasswords && kinds.includes("passwords") && <div className="grid gap-2">
          <BfSwitch checked={includePasswords} onChange={setIncludePasswords} label="Include password values" description="Decrypted values, notes, and one-time password seeds are written to passwords.csv. Requires access to passwords in every selected organization." />
        </div>}
        <BfSelect label="Keep download for" value={retentionDays} onValueChange={setRetentionDays} options={RETENTION_OPTIONS} className="max-w-xs"
          hint="After this the zip is deleted and its download link stops working." />
        <div><BfButton icon={<Play size={15} />} disabled={busy === "start" || !organizationIds.length || !kinds.length} onClick={() => setConfirmStart(true)}>{busy === "start" ? "Starting export…" : "Start export"}</BfButton></div>
      </section>
      {notice && <BfAlert tone="success" title="Export started">{notice}</BfAlert>}
      {error && <BfAlert tone="danger" title="Export action failed">{error}</BfAlert>}
      <BfDataTable<ExportJob>
        rows={jobs} onRowActivate={job => setSelectedId(job.id)} columns={columns} getRowId={(job) => job.id} ariaLabel="Exports" caption="Past exports" loading={loading}
        toolbar={<div className="flex items-center justify-between gap-2"><h2 className="text-lg font-semibold">Past exports</h2><BfButton variant="secondary" icon={<RefreshCw size={15} />} onClick={() => void refresh()}>Refresh</BfButton></div>}
        emptyState={{ title: "No exports yet", description: "Start an export above. Completed zips stay here until they expire or you delete them." }}
      />
    </div>
    {selected && <JobDrawer job={selected} columns={columns} close={() => setSelectedId("")} title="Export details" />}
    <BfDialog open={confirmStart} onOpenChange={setConfirmStart} title="Start this export?"
      description="Every export and download is recorded in the audit trail."
      footer={<><BfButton variant="secondary" onClick={() => setConfirmStart(false)}>Cancel</BfButton><BfButton icon={<Play size={15} />} disabled={busy === "start"} onClick={() => void startExport()}>Start export</BfButton></>}>
      <BfAlert tone="warning" title="Exported data leaves Bifrost's access controls">
        <p data-testid="export-warning">{EXPORT_WARNING}</p>
        {includePasswords && canIncludePasswords && <p className="mt-2"><strong>This export includes password values, notes and one-time password seeds unencrypted.</strong></p>}
      </BfAlert>
    </BfDialog>
    <BfDialog open={Boolean(confirmDelete)} onOpenChange={(open) => { if (!open) setConfirmDelete(null); }} title={confirmDelete && ACTIVE.has(confirmDelete.status) ? "Cancel this export?" : "Delete this export?"}
      description="The export and its stored zip are removed. The audit trail keeps a record."
      footer={<><BfButton variant="secondary" onClick={() => setConfirmDelete(null)}>Keep export</BfButton><BfButton variant="danger" disabled={Boolean(busy)} onClick={() => confirmDelete && void act(confirmDelete, "delete")}>Delete export</BfButton></>}>
      <p>{confirmDelete ? (confirmDelete.organization_names ?? confirmDelete.organization_ids).join(", ") : ""}</p>
    </BfDialog>
  </div>;
}
