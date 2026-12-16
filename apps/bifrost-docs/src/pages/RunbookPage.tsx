import { JobDrawer, RunbookPreview } from "@/components/JobDrawer";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BookOpen, Download, ExternalLink, RefreshCw, RotateCcw, Trash2 } from "lucide-react";
import { tables, useWorkflowMutation } from "@/lib/data";
import { BfAlert } from "@/components/bifrost/BfAlert";
import { BfButton } from "@/components/bifrost/BfButton";
import { BfChip } from "@/components/bifrost/BfChip";
import { BfDataTable, type BfDataColumn } from "@/components/bifrost/BfDataTable";
import { BfDialog } from "@/components/bifrost/BfDialog";
import { BfSelect } from "@/components/bifrost/BfSelect";
import { expiresLabel, RETENTION_DEFAULT_DAYS, RETENTION_OPTIONS } from "@/lib/retention";
import { BfMultiSelect } from "@/components/bifrost/BfCombobox";
import { BfCheckbox } from "@/components/bifrost/BfSelection";
import { useDocsOrganizations } from "@/components/layout/useDocsOrganizations";
import { loadRunbookChoices, RUNBOOK_KINDS, type RunbookKind } from "@/lib/runbook";
import type { TableQuery } from "@/lib/table-query";

export const RUNBOOK_PATH = "/runbook";
export const runbookWorkflowRefs = {
  start: "functions/exports.py::docs_runbook_start",
  list: "functions/exports.py::docs_runbook_list",
  download: "functions/exports.py::docs_runbook_download",
  resume: "functions/exports.py::docs_runbook_resume",
  remove: "functions/exports.py::docs_runbook_delete",
} as const;

const ALL_KINDS = RUNBOOK_KINDS.map((item) => item.kind);
const ACTIVE = new Set(["queued", "running", "assembling"]);
const POLL_MS = 5000;
const query = tables.query as unknown as TableQuery;

export type RunbookJob = {
  id: string;
  format?: string;
  organization_ids: string[];
  organization_names?: string[] | null;
  kinds: RunbookKind[];
  status: string;
  counts?: Record<string, Record<string, number>> | null;
  images_included?: number | null;
  images_omitted?: number | null;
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
type RunbookList = { runbooks: RunbookJob[]; is_admin?: boolean };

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
function recordTotal(job: RunbookJob) {
  return Object.values(job.counts ?? {}).reduce((sum, kinds) => sum + Object.values(kinds ?? {}).reduce((inner, count) => inner + (Number(count) || 0), 0), 0);
}
function statusTone(status: string): "neutral" | "success" | "warning" | "danger" | "info" {
  if (status === "completed") return "success";
  if (status === "failed") return "danger";
  if (status === "cancelled") return "warning";
  return ACTIVE.has(status) ? "info" : "neutral";
}
const statusLabel = (status: string) => ({ queued: "Queued", running: "Collecting records", assembling: "Building file", completed: "Ready", failed: "Failed", cancelled: "Cancelled" } as Record<string, string>)[status] ?? status;

/** Save the signed file under its runbook name; a cross-origin refusal falls back to opening it. */
async function saveFile(url: string, fileName: string) {
  try {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const blob = new Blob([await response.blob()], { type: "text/html" });
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = objectUrl; link.download = fileName; link.rel = "noopener";
    document.body.append(link); link.click(); link.remove();
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
  } catch {
    window.open(url, "_blank", "noopener");
  }
}

export function RunbookPage() {
  const { organizations, organizationId, loading: organizationsLoading, error: organizationsError, mode } = useDocsOrganizations();
  const start = useWorkflowMutation<RunbookJob>(runbookWorkflowRefs.start);
  const list = useWorkflowMutation<RunbookList>(runbookWorkflowRefs.list);
  const download = useWorkflowMutation<{ url: string; file_name?: string }>(runbookWorkflowRefs.download);
  const resume = useWorkflowMutation(runbookWorkflowRefs.resume);
  const remove = useWorkflowMutation(runbookWorkflowRefs.remove);
  const listRef = useRef(list.mutate); listRef.current = list.mutate;
  const [organizationIds, setOrganizationIds] = useState<string[]>([]);
  const [kinds, setKinds] = useState<RunbookKind[]>(ALL_KINDS);
  const [folderKeys, setFolderKeys] = useState<string[]>([]);
  const [assetTypeKeys, setAssetTypeKeys] = useState<string[]>([]);
  const [retentionDays, setRetentionDays] = useState(String(RETENTION_DEFAULT_DAYS));
  const [choices, setChoices] = useState<{ folders: Array<{ key: string; label: string }>; assetTypes: Array<{ key: string; label: string }> }>({ folders: [], assetTypes: [] });
  const [selectedId, setSelectedId] = useState("");
  const [jobs, setJobs] = useState<RunbookJob[]>([]);
  const [isAdmin, setIsAdmin] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState("");
  const [confirmDelete, setConfirmDelete] = useState<RunbookJob | null>(null);
  const fixed = mode.kind === "fixed" || organizations.length === 1;
  const names = new Map(organizations.map((organization) => [organization.id, organization.name]));

  const refresh = useCallback(async () => {
    try {
      const result = await listRef.current({});
      setJobs(Array.isArray(result?.runbooks) ? result.runbooks.filter((job) => !job.format || job.format === "runbook") : []);
      setIsAdmin(result?.is_admin === true);
      setError("");
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);
  const selectedJob = jobs.find(job => job.id === selectedId);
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

  const selected = useMemo(() => organizationIds.flatMap((id) => organizations.filter((organization) => organization.id === id)), [organizationIds, organizations]);
  const choicesKey = selected.map((organization) => organization.id).join(",");
  useEffect(() => {
    let current = true;
    setFolderKeys([]); setAssetTypeKeys([]);
    if (!selected.length) { setChoices({ folders: [], assetTypes: [] }); return; }
    loadRunbookChoices(query, selected).then((loaded) => { if (current) setChoices(loaded); }).catch(() => { if (current) setChoices({ folders: [], assetTypes: [] }); });
    return () => { current = false; };
  }, [choicesKey]);

  function toggleKind(kind: RunbookKind, checked: boolean) {
    setKinds((current) => checked ? ALL_KINDS.filter((candidate) => candidate === kind || current.includes(candidate)) : current.filter((candidate) => candidate !== kind));
  }

  async function generate() {
    setError(""); setNotice(""); setBusy("start");
    try {
      await start.mutate({
        organization_ids: organizationIds,
        kinds,
        retention_days: Number(retentionDays),
        ...(kinds.includes("documents") && folderKeys.length ? { folder_ids: folderKeys } : {}),
        ...(kinds.includes("flexible_assets") && assetTypeKeys.length ? { asset_type_ids: assetTypeKeys } : {}),
      });
      setNotice(`Generating a runbook for ${organizationIds.length} ${organizationIds.length === 1 ? "organization" : "organizations"}. It continues in the background; download it from the list below when it is ready.`);
      await refresh();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy("");
    }
  }

  async function act(job: RunbookJob, action: "download" | "open" | "resume" | "delete") {
    setError(""); setNotice(""); setBusy(`${action}:${job.id}`);
    // Open the tab inside the click so popup blockers allow it, then point it at the signed link.
    const tab = action === "open" ? window.open("", "_blank") : null;
    try {
      if (action === "download" || action === "open") {
        const result = await download.mutate({ export_id: job.id });
        if (action === "open") {
          if (tab) { tab.opener = null; tab.location.href = result.url; } else window.open(result.url, "_blank", "noopener");
        } else {
          await saveFile(result.url, result.file_name || job.file_name || "Runbook.html");
        }
      } else if (action === "resume") {
        await resume.mutate({ export_id: job.id });
      } else {
        await remove.mutate({ export_id: job.id });
        setConfirmDelete(null);
      }
      if (action === "resume" || action === "delete") await refresh();
    } catch (failure) {
      tab?.close();
      setError(errorText(failure));
    } finally {
      setBusy("");
    }
  }

  const organizationLabel = (job: RunbookJob) => (job.organization_names?.length ? job.organization_names : job.organization_ids.map((id) => names.get(id) ?? id)).join(", ");
  const columns: BfDataColumn<RunbookJob>[] = [
    { id: "organizations", header: "Organization", cell: organizationLabel, clampLines: 3 },
    { id: "status", header: "Status", cell: (job) => <span className="grid gap-1"><BfChip tone={statusTone(job.status)}>{statusLabel(job.status)}</BfChip>{job.error && <small className="text-xs text-muted-foreground">{job.error}</small>}{(job.images_omitted ?? 0) > 0 && job.status === "completed" && <small className="text-xs text-muted-foreground">{job.images_omitted} image{job.images_omitted === 1 ? "" : "s"} not embedded</small>}</span> },
    { id: "records", header: "Records", align: "end", cell: (job) => recordTotal(job).toLocaleString() },
    { id: "requested", header: "Requested", cell: (job) => `${timeLabel(job.created_at)}${isAdmin && job.requested_by_name ? ` by ${job.requested_by_name}` : ""}` },
    { id: "size", header: "Size", align: "end", cell: (job) => sizeLabel(job.size_bytes) },
    { id: "expires", header: "Expires", cell: (job) => job.status === "completed" ? <span title={timeLabel(job.expires_at)}>{expiresLabel(job.expires_at)}</span> : "—" },
    { id: "actions", header: "Actions", cell: (job) => <span className="flex flex-wrap gap-2">
      {job.downloadable && <BfButton variant="secondary" icon={<Download size={15} />} disabled={Boolean(busy)} onClick={() => void act(job, "download")} aria-label={`Download runbook ${organizationLabel(job)}`}>Download</BfButton>}
      {job.downloadable && selectedId !== job.id && <BfButton variant="ghost" onClick={() => setSelectedId(job.id)} aria-label={`Open runbook ${organizationLabel(job)}`}>Open</BfButton>}
      {job.status === "failed" && <BfButton variant="secondary" icon={<RotateCcw size={15} />} disabled={Boolean(busy)} onClick={() => void act(job, "resume")}>Resume</BfButton>}
      <BfButton variant="ghost" icon={<Trash2 size={15} />} disabled={Boolean(busy)} onClick={() => setConfirmDelete(job)} aria-label={`Delete runbook ${organizationLabel(job)}`}>{ACTIVE.has(job.status) ? "Cancel" : "Delete"}</BfButton>
    </span> },
  ];

  return <div className="docs-page runbook-page">
    <section className="page-heading"><div><p className="section-kicker">Documentation</p><h1>Runbooks</h1><p>Generate a print-ready runbook for one or more organizations. It is built in the background as a single HTML file you download, open in a browser, and print or save as PDF.</p></div></section>
    <div className="grid gap-6">
      <section className="grid gap-4 max-w-3xl" aria-labelledby="new-runbook-heading">
        <h2 id="new-runbook-heading" className="text-lg font-semibold">New runbook</h2>
        {organizationsError && <BfAlert tone="danger" title="Organizations could not load">{organizationsError}</BfAlert>}
        <BfMultiSelect label="Organizations" value={organizationIds} onValueChange={setOrganizationIds} loading={organizationsLoading} disabled={fixed && organizationIds.length > 0}
          placeholder="Choose organizations" searchPlaceholder="Search organizations" maxDisplayedItems={3}
          options={organizations.map((organization) => ({ value: organization.id, label: organization.name }))}
          hint={fixed ? "Runbooks include your organization only." : "Each organization gets its own cover page and contents."} />
        <fieldset className="grid gap-2 sm:grid-cols-2">
          <legend className="mb-2 text-sm font-semibold">Include</legend>
          {RUNBOOK_KINDS.map((item) => <BfCheckbox key={item.kind} checked={kinds.includes(item.kind)} onChange={(checked) => toggleKind(item.kind, checked)}>{item.label}<small className="block text-xs text-muted-foreground">{item.description}</small></BfCheckbox>)}
        </fieldset>
        {kinds.includes("documents") && <BfMultiSelect label="Document folders" value={folderKeys} onValueChange={setFolderKeys} disabled={!selected.length}
          placeholder="All folders" searchPlaceholder="Search folders" options={choices.folders.map((folder) => ({ value: folder.key, label: folder.label }))}
          hint="Leave empty to include every document you can read. A folder includes its subfolders." />}
        {kinds.includes("flexible_assets") && <BfMultiSelect label="Asset types" value={assetTypeKeys} onValueChange={setAssetTypeKeys} disabled={!selected.length}
          placeholder="All asset types" searchPlaceholder="Search asset types" options={choices.assetTypes.map((type) => ({ value: type.key, label: type.label }))}
          hint="Leave empty to include every asset type." />}
        <p className="text-sm text-muted-foreground">Password values are never included. Records you cannot see in Docs are left out. Images are embedded up to 150 MB per runbook; beyond that they appear as placeholders.</p>
        <BfSelect label="Keep download for" value={retentionDays} onValueChange={setRetentionDays} options={RETENTION_OPTIONS} className="max-w-xs"
          hint="After this the runbook file is deleted and its download link stops working." />
        <div><BfButton icon={<BookOpen size={15} />} disabled={busy === "start" || !organizationIds.length || !kinds.length} onClick={() => void generate()}>{busy === "start" ? "Starting…" : "Generate runbook"}</BfButton></div>
      </section>
      {notice && <BfAlert tone="success" title="Runbook started">{notice}</BfAlert>}
      {error && <BfAlert tone="danger" title="Runbook action failed">{error}</BfAlert>}
      <BfDataTable<RunbookJob>
        rows={jobs} onRowActivate={job => setSelectedId(job.id)} columns={columns} getRowId={(job) => job.id} ariaLabel="Runbooks" caption={isAdmin ? "Runbooks" : "Your runbooks"} loading={loading}
        toolbar={<div className="flex items-center justify-between gap-2"><h2 className="text-lg font-semibold">{isAdmin ? "Runbooks" : "Your runbooks"}</h2><BfButton variant="secondary" icon={<RefreshCw size={15} />} onClick={() => void refresh()}>Refresh</BfButton></div>}
        emptyState={{ title: "No runbooks yet", description: "Generate one above. Finished runbooks stay here until they expire or you delete them." }}
      />
    </div>
    {selectedJob && <JobDrawer key={selectedJob.id} job={selectedJob} columns={columns} close={() => setSelectedId("")} title="Runbook details"
      headerActions={selectedJob.downloadable && <button type="button" aria-label="Open in new tab" title="Open in new tab" disabled={Boolean(busy)} onClick={() => void act(selectedJob, "open")}><ExternalLink size={16} /></button>}>
      {selectedJob.downloadable && <RunbookPreview load={() => download.mutate({ export_id: selectedJob.id })} />}
    </JobDrawer>}
    <BfDialog open={Boolean(confirmDelete)} onOpenChange={(open) => { if (!open) setConfirmDelete(null); }} title={confirmDelete && ACTIVE.has(confirmDelete.status) ? "Cancel this runbook?" : "Delete this runbook?"}
      description="The runbook and its stored file are removed. The audit trail keeps a record."
      footer={<><BfButton variant="secondary" onClick={() => setConfirmDelete(null)}>Keep runbook</BfButton><BfButton variant="danger" disabled={Boolean(busy)} onClick={() => confirmDelete && void act(confirmDelete, "delete")}>Delete runbook</BfButton></>}>
      <p>{confirmDelete ? organizationLabel(confirmDelete) : ""}</p>
    </BfDialog>
  </div>;
}
