import { useCallback, useEffect, useState } from "react";
import { ChevronDown, ChevronRight, History, Loader2, RotateCcw } from "lucide-react";
import { useWorkflowMutation } from "@/lib/data";
import { BfAlert } from "@/components/bifrost/BfAlert";
import { BfButton } from "@/components/bifrost/BfButton";
import { BfChip } from "@/components/bifrost/BfChip";
import { BfDialog } from "@/components/bifrost/BfDialog";
import "./RevisionHistory.css";

export const REVISION_WORKFLOWS = {
  list: "functions/revisions.py::docs_list_revisions",
  restore: "functions/revisions.py::docs_restore_revision",
  update: "functions/revisions.py::docs_update_record",
} as const;

/** Record kinds with revision history (mirrors modules/revisions.py TRACKED). */
export const REVISION_KINDS = new Set(["documents", "configurations", "locations", "domains", "ssl-certificates", "flexible-assets", "passwords"]);
/** Record kinds edited through docs_update_record (mirrors functions/revisions.py EDITABLE_KINDS). */
export const REVISION_EDIT_KINDS = new Set(["configurations", "locations", "domains", "ssl-certificates", "flexible-assets"]);

export type Revision = { id: string; created_at?: string; actor_name?: string | null; action: string; changed: string[]; values: Record<string, unknown> };
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);
const when = (value?: string) => { const date = value ? new Date(value) : null; return date && !Number.isNaN(date.getTime()) ? date.toLocaleString() : "Unknown time"; };
const shown = (value: unknown) => value === null || value === undefined || value === "" ? "—" : typeof value === "string" ? value.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 400) : JSON.stringify(value).slice(0, 400);

/** Earlier versions of a record, each restorable by Editors. */
export function RevisionHistory({ kind, recordId, name, canRestore, onClose, onRestored }: { kind: string; recordId: string; name: string; canRestore: boolean; onClose: () => void; onRestored: () => void }) {
  const list = useWorkflowMutation<{ revisions: Revision[] }>(REVISION_WORKFLOWS.list);
  const restore = useWorkflowMutation(REVISION_WORKFLOWS.restore);
  const [revisions, setRevisions] = useState<Revision[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [open, setOpen] = useState("");
  const [confirming, setConfirming] = useState("");

  const load = useCallback(async () => {
    setLoading(true); setError("");
    try { setRevisions((await list.mutate({ kind, record_id: recordId }))?.revisions ?? []); } catch (failure) { setError(errorText(failure)); } finally { setLoading(false); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind, recordId]);
  useEffect(() => { void load(); }, [load]);

  async function restoreRevision(revision: Revision) {
    setError("");
    try { await restore.mutate({ revision_id: revision.id }); setConfirming(""); onRestored(); await load(); } catch (failure) { setError(errorText(failure)); }
  }

  return <BfDialog open onOpenChange={(next) => { if (!next && !restore.loading) onClose(); }} title="History" description={name}
    footer={<BfButton variant="secondary" onClick={onClose}>Close</BfButton>}>
    <div className="revision-history">
      {loading && !revisions.length ? <p className="revision-history__muted"><Loader2 className="spin" size={14} />Loading history…</p>
        : !revisions.length ? <p className="revision-history__muted"><History size={14} aria-hidden="true" />No earlier versions yet. Each edit keeps the previous version here.</p>
        : <ol className="revision-history__list">{revisions.map((revision) => <li key={revision.id}>
          <div className="revision-history__row">
            <button type="button" className="revision-history__toggle" aria-expanded={open === revision.id} onClick={() => setOpen(open === revision.id ? "" : revision.id)}>
              {open === revision.id ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
              <span><strong>{when(revision.created_at)}</strong><small>{revision.action === "create" ? "Created" : revision.action === "restore" ? "Before a restore" : "Before an edit"}{revision.actor_name ? ` by ${revision.actor_name}` : ""}</small></span>
            </button>
            <span className="revision-history__changed">{revision.changed.map((field) => <BfChip key={field}>{field}</BfChip>)}</span>
            {canRestore && (confirming === revision.id
              ? <span className="revision-history__confirm"><BfButton variant="secondary" onClick={() => setConfirming("")}>Cancel</BfButton><BfButton disabled={restore.loading} icon={restore.loading ? <Loader2 className="spin" size={14} /> : <RotateCcw size={14} />} onClick={() => void restoreRevision(revision)}>Restore this version</BfButton></span>
              : <BfButton variant="ghost" aria-label={`Restore version from ${when(revision.created_at)}`} icon={<RotateCcw size={14} />} onClick={() => setConfirming(revision.id)}>Restore</BfButton>)}
          </div>
          {open === revision.id && <dl className="revision-history__values">{Object.entries(revision.values).map(([key, value]) => <div key={key}><dt>{key.replace(/_/g, " ")}</dt><dd>{shown(value)}</dd></div>)}</dl>}
        </li>)}</ol>}
      {error && <BfAlert tone="danger" title="History action failed">{error}</BfAlert>}
    </div>
  </BfDialog>;
}
