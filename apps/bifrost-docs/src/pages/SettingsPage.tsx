import { AssetIcon } from "@/components/AssetIcon";
import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import { Link, NavLink, Navigate, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { Download, ExternalLink, FileUp, Library, Plus, RefreshCw, Trash2 } from "lucide-react";
import { useBifrostContext } from "bifrost";
import { tables, useWorkflowMutation } from "@/lib/data";
import { NavigationOrder } from "@/components/NavigationOrder";
import { AssetTypeEditor, assetTypeDefaults, normalizeAssetTypeFields, safeAssetTypeFields, type AssetTypeValues } from "@/components/AssetTypeEditor";
import { ASSET_TYPE_TEMPLATE_MAX_BYTES, assetTypeFieldTemplate, assetTypeValuesFromTemplate, bundledAssetTypeTemplates, exportAssetTypeTemplate, parseAssetTypeTemplate } from "@/components/AssetTypeTemplates";
import { BfAlert } from "@/components/bifrost/BfAlert";
import { BfButton } from "@/components/bifrost/BfButton";
import { BfSelect } from "@/components/bifrost/BfSelect";
import { BfSwitch } from "@/components/bifrost/BfSelection";
import { BfTextField } from "@/components/bifrost/BfField";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useDocsOrganizations } from "@/components/layout/useDocsOrganizations";
import { cn } from "@/lib/ds-utils";
import { useTableInvalidation } from "@/lib/table-realtime";
import { queryAllPages } from "@/lib/table-query";
import { AccessSettings, ItGlueSettings } from "@/components/AccessSettings";
import { StaffAccessSettings } from "@/components/StaffAccessSettings";
import { NAVIGATION_UPDATED_EVENT, NAVIGATION_WORKFLOW, SAVE_NAVIGATION_WORKFLOW, normalizeNavigation, reconcileNavigation, type DocsNavigation } from "@/lib/navigation";
import { IntegrationSourcesSection } from "@/components/IntegrationSourcesSection";

type Row = Record<string, unknown> & { id: string };
const SECTIONS = [{ path: "/settings/access", label: "Customer access" }, { path: "/settings/staff", label: "Staff access" }, { path: "/settings/itglue", label: "IT Glue" }, { path: "/settings/custom-asset-types", label: "Asset types" }, { path: "/settings/navigation", label: "Navigation" }, { path: "/settings/knowledge", label: "Knowledge & agent" }, { path: "/settings/backup", label: "Backup & recovery" }];
const aliases: Record<string, string> = { "/settings/ai": "/settings/knowledge", "/settings/exports": "/settings/backup" };
export const normalizeSettingsPath = (path: string) => aliases[path] ?? path;
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);

function OrganizationPicker({ label = "Bifrost organization" }: { label?: string }) {
  const { organizations, organizationId, setOrganizationId, loading } = useDocsOrganizations();
  return <BfSelect label={label} value={organizationId} onValueChange={setOrganizationId} options={[{ value: "", label: loading ? "Loading organizations…" : "Choose an organization" }, ...organizations.map((organization) => ({ value: organization.id, label: organization.name }))]} disabled={loading} />;
}

function assetTypeRow(document: { id: string; data?: Record<string, unknown> }): Row {
  const data = document.data ?? {}; return { ...data, id: document.id, fields: safeAssetTypeFields(normalizeAssetTypeFields(data.fields)), active: data.active !== false };
}

type AssetTypeDraft = { kind: "draft"; action: "create" | "import"; initial: AssetTypeValues; requestId: string; notice?: string };
type AssetTypeEditing = Row | AssetTypeDraft | null;
const isAssetTypeDraft = (value: AssetTypeEditing): value is AssetTypeDraft => Boolean(value && "kind" in value && value.kind === "draft");

function CustomAssetTypesSection() {
  // Asset types are one shared library for every organization; "shared" is only the load scope key.
  const [preview, setPreview] = useState<{ filename: string; json: string } | null>(null);
  const [loadError, setLoadError] = useState("");
  const organizationId = "shared"; const [types, setTypes] = useState<Row[]>([]); const [loading, setLoading] = useState(true); const [error, setError] = useState(""); const [editing, setEditing] = useState<AssetTypeEditing>(null); const [saving, setSaving] = useState(false); const [templatePicker, setTemplatePicker] = useState(false); const [tableId, setTableId] = useState<string | null>(null); const [tableScope, setTableScope] = useState(""); const [realtimeRefresh, setRealtimeRefresh] = useState(0); const requestRef = useRef(0); const organizationRef = useRef(organizationId); const importInputRef = useRef<HTMLInputElement>(null); const manageAssetType = useWorkflowMutation<{ type_id: string }>("functions/asset_types.py::docs_manage_asset_type"); organizationRef.current = organizationId;
  const scope = organizationId;
  const load = useCallback(async () => {
    if (organizationRef.current !== organizationId) return;
    const request = ++requestRef.current;
    const current = () => request === requestRef.current && organizationRef.current === organizationId;
    setLoading(true);
    setError("");
    setLoadError("");
    try {
      let resolvedTableId: string | null = null;
      const rows = await queryAllPages(tables.query, "docs-flexible-asset-types", { order_by: "name", order_dir: "asc" }, {
        isCurrent: current,
        onTableResolved: (id) => { resolvedTableId = id; },
      });
      if (!rows || !current()) return;
      setTableId(resolvedTableId);
      setTableScope(scope);
      setTypes(rows.map(assetTypeRow));
    } catch (failure) {
      if (!current()) return;
      setTableId(null);
      setTableScope("");
      setTypes([]);
      setLoadError(errorText(failure));
    } finally {
      if (current()) setLoading(false);
    }
  }, [organizationId, realtimeRefresh, scope]);
  useEffect(() => { requestRef.current += 1; setEditing(null); setTemplatePicker(false); setPreview(null); setTypes([]); setTableId(null); setTableScope(""); setError(""); setLoadError(""); }, [scope]);
  useEffect(() => { void load(); }, [load]);
  const creating = isAssetTypeDraft(editing);
  useTableInvalidation((editing && !creating) || tableScope !== scope ? null : tableId, null, () => setRealtimeRefresh((value) => value + 1), () => { setTableId(null); setTableScope(""); setTypes([]); setLoading(false); setError(""); setLoadError(""); });
  const fieldTemplates = useMemo(() => {
    if (!creating) return [];
    return types.flatMap((type) => normalizeAssetTypeFields(type.fields).flatMap((field, index) => {
      const template = assetTypeFieldTemplate(field);
      return template ? [{ id: `${type.id}-${index}`, assetType: String(type.name ?? type.id), field: template }] : [];
    }));
  }, [creating, types]);
  function openDraft(initial = assetTypeDefaults(), action: AssetTypeDraft["action"] = "create", notice?: string) { setError(""); setTemplatePicker(false); setEditing({ kind: "draft", action, initial, requestId: crypto.randomUUID(), notice }); }
  async function save(values: AssetTypeValues) {
    if (!organizationId) throw new Error("Choose an organization before saving an asset type.");
    const mutationOrganizationId = organizationId; setSaving(true);
    try {
      const payload = { name: values.name, icon: values.icon, active: values.active, fields: safeAssetTypeFields(values.fields) };
      const result = isAssetTypeDraft(editing)
        ? await manageAssetType.mutate({ action: editing.action, request_id: editing.requestId, values: payload })
        : editing ? await manageAssetType.mutate({ action: "update", type_id: editing.id, values: payload }) : null;
      if (!result?.type_id) throw new Error("The asset type was not saved. Try again.");
      if (organizationRef.current !== mutationOrganizationId) return;
      setEditing(null); await load();
    } finally { if (organizationRef.current === mutationOrganizationId) setSaving(false); }
  }
  async function setActive(row: Row, active: boolean) { if (!organizationId) return; const mutationOrganizationId = organizationId; setError(""); try { await manageAssetType.mutate({ action: "update", type_id: row.id, values: { active } }); if (organizationRef.current === mutationOrganizationId) await load(); } catch (failure) { if (organizationRef.current === mutationOrganizationId) setError(errorText(failure)); } }
  async function remove(row: Row) { if (!organizationId || !window.confirm(`Delete ${String(row.name ?? "this asset type")}?`)) return; const mutationOrganizationId = organizationId; setError(""); try { await manageAssetType.mutate({ action: "delete", type_id: row.id }); if (organizationRef.current !== mutationOrganizationId) return; if (editing && !isAssetTypeDraft(editing) && editing.id === row.id) setEditing(null); await load(); } catch (failure) { if (organizationRef.current === mutationOrganizationId) setError(errorText(failure)); } }
  async function importTemplate(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]; event.target.value = "";
    if (!file) return;
    if (file.size > ASSET_TYPE_TEMPLATE_MAX_BYTES) { setError("Choose a JSON file up to 1 MiB."); return; }
    try { const parsed = parseAssetTypeTemplate(await file.text()); if (!parsed.definition) { setError(parsed.errors.join(" ")); return; } openDraft(assetTypeValuesFromTemplate(parsed.definition), "import", `Imported ${file.name}. Saving creates a shared definition for all organizations.`); }
    catch (failure) { setError(errorText(failure)); }
  }
  function exportType(row: Row) {
    try {
      if (row.source_system === "itglue") throw new Error("IT Glue definitions are source-managed and cannot be exported as portable templates.");
      const definition = exportAssetTypeTemplate(assetTypeDefaults({ name: typeof row.name === "string" ? row.name : "", icon: typeof row.icon === "string" ? row.icon : "", active: row.active !== false, fields: normalizeAssetTypeFields(row.fields) }));
      const filename = (definition.name.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").toLowerCase() || "asset-type") + ".json";
      setPreview({ filename, json: JSON.stringify(definition, null, 2) + "\n" });
    } catch (failure) { setError(errorText(failure)); }
  }
  if (preview) {
    const download = () => {
      const url = URL.createObjectURL(new Blob([preview.json], { type: "application/json" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = preview.filename;
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setPreview(null);
    };
    return <Card>
      <CardHeader><CardTitle>Review {preview.filename}</CardTitle></CardHeader>
      <CardContent className="grid gap-4">
        <p>Check default values and dropdown choices for client information before sharing this file.</p>
        <pre className="max-h-[50vh] overflow-auto rounded border bg-muted p-3 text-xs">{preview.json}</pre>
        <div className="flex gap-2">
          <BfButton icon={<Download size={15} />} onClick={download}>Download JSON</BfButton>
          <BfButton variant="secondary" onClick={() => setPreview(null)}>Cancel</BfButton>
        </div>
      </CardContent>
    </Card>;
  }
  if (editing) {
    const initial = creating ? editing.initial : assetTypeDefaults({
      name: typeof editing.name === "string" ? editing.name : "",
      icon: typeof editing.icon === "string" ? editing.icon : "",
      active: editing.active !== false,
      fields: normalizeAssetTypeFields(editing.fields),
    });
    return <Card>
      <CardHeader><CardTitle>{creating ? "New asset type" : `Edit ${String(editing.name ?? "asset type")}`}</CardTitle></CardHeader>
      <CardContent className="grid gap-4">
        {creating && <BfAlert tone="info" title="Shared definition">{editing.notice ?? "Saving creates a new shared definition for every organization. It does not change existing assets or template files."}</BfAlert>}
        <AssetTypeEditor
          initial={initial}
          assetTargets={types.map(type => ({ value: `flexible-assets:${type.id}`, label: `Asset · ${type.name}` }))}
          saving={saving || manageAssetType.loading}
          sourceMapped={!creating && editing.source_system === "itglue"}
          fieldTemplates={creating ? { items: fieldTemplates, loading, error: loadError, onRetry: () => void load() } : undefined}
          onSave={save}
          onCancel={() => { setEditing(null); void load(); }}
        />
      </CardContent>
    </Card>;
  }
  return <div className="grid gap-4"><div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="text-xl font-semibold">Asset types</h2><p className="text-sm text-muted-foreground">Types are shared across all organizations. Each organization keeps its own asset records.</p></div><div className="flex flex-wrap gap-2"><BfButton icon={<Plus size={15} />} onClick={() => openDraft()}>New asset type</BfButton><BfButton variant="secondary" icon={<Library size={15} />} onClick={() => setTemplatePicker((open) => !open)}>From template</BfButton><BfButton variant="secondary" icon={<FileUp size={15} />} onClick={() => importInputRef.current?.click()}>Import JSON</BfButton><input ref={importInputRef} className="sr-only" type="file" accept="application/json,.json" aria-label="Import asset type JSON" onChange={(event) => void importTemplate(event)} /></div></div>{templatePicker && <Card><CardHeader><CardTitle>Starter templates</CardTitle></CardHeader><CardContent className="grid gap-3">{bundledAssetTypeTemplates.map((template) => <div className="rounded border border-[var(--bf-line)] p-3" key={template.name}><div className="flex flex-wrap items-center justify-between gap-2"><div><strong>{template.name}</strong><p className="text-sm text-muted-foreground">{template.fields.map((field) => `${field.name}${field.required ? " (required)" : ""}${field.options ? `: ${field.options.join(", ")}` : ""}`).join(" · ")}</p></div><BfButton variant="secondary" onClick={() => openDraft(assetTypeValuesFromTemplate(template))}>Use {template.name} template</BfButton></div></div>)}</CardContent></Card>}{(error || loadError) && <BfAlert tone="danger" title="Asset type action failed">{error || loadError}<div className="mt-2"><BfButton variant="secondary" icon={<RefreshCw size={15} />} onClick={() => void load()}>Retry</BfButton></div></BfAlert>}{loading ? <p className="text-sm text-muted-foreground">Loading asset types…</p> : types.length === 0 ? <BfAlert tone="info" title="No asset types">Create a native type, use a starter template, import JSON, or run the IT Glue migration.</BfAlert> : <div className="grid gap-2">{types.map((type) => { const exportBlocked = type.source_system === "itglue" || normalizeAssetTypeFields(type.fields).some((field) => field.readOnly); return <Card key={type.id}><CardContent className="flex flex-wrap items-center gap-3 py-3"><AssetIcon name={type.icon} size={18} aria-hidden="true" /><div className="min-w-40 flex-1"><strong>{String(type.name ?? type.id)}</strong><p className="text-xs text-muted-foreground">{Array.isArray(type.fields) ? type.fields.length : 0} fields{type.source_system === "itglue" ? " · mapped from IT Glue" : ""}{exportBlocked ? " · portable export unavailable for source-only fields" : ""}</p></div><BfSwitch checked={type.active !== false} label={type.active === false ? "Inactive" : "Active"} ariaLabel={`Set ${String(type.name ?? "asset type")} active`} onChange={(active) => void setActive(type, active)} /><BfButton variant="secondary" onClick={() => setEditing(type)}>Edit</BfButton>{!exportBlocked && <BfButton variant="secondary" icon={<Download size={15} />} onClick={() => exportType(type)}>Export JSON</BfButton>}<BfButton variant="danger" icon={<Trash2 size={15} />} onClick={() => void remove(type)}>Delete</BfButton></CardContent></Card>; })}</div>}</div>;
}

function KnowledgeSection() {
  const { organizationId, loading: organizationsLoading } = useDocsOrganizations(); const sync = useWorkflowMutation("functions/indexing.py::docs_sync_knowledge_index"); const [result, setResult] = useState<Record<string, unknown> | null>(null); const [error, setError] = useState(""); const [offset, setOffset] = useState(0);
  useEffect(() => { setOffset(0); setResult(null); setError(""); }, [organizationId]);
  async function runSync(nextOffset = offset) { if (!organizationId) { setError("Choose a Bifrost organization first."); return; } setError(""); try { const outcome = await sync.mutate({ organization_id: organizationId, offset: nextOffset }) as Record<string, unknown>; setResult(outcome); setOffset(typeof outcome.next_offset === "number" ? outcome.next_offset : 0); } catch (failure) { setError(errorText(failure)); } }
  return <div className="grid gap-4"><Card><CardHeader><CardTitle>Knowledge index repair</CardTitle></CardHeader><CardContent className="grid gap-3"><p className="text-sm text-muted-foreground">Rebuild the safe search subset for one organization in bounded pages.</p><OrganizationPicker /><div className="flex flex-wrap gap-2"><BfButton disabled={sync.loading || organizationsLoading || !organizationId} onClick={() => void runSync(0)}>{sync.loading ? "Syncing…" : result?.next_offset != null ? "Restart sync" : "Sync knowledge page"}</BfButton>{result?.next_offset != null && <BfButton variant="secondary" disabled={sync.loading} onClick={() => void runSync(offset)}>Continue from {offset}</BfButton>}</div>{error && <BfAlert tone="danger" title="Knowledge sync failed">{error}</BfAlert>}{result && <BfAlert tone="success" title="Knowledge sync complete">Indexed {String(result.indexed ?? "?")}, removed {String(result.removed ?? "?")} of {String(result.processed ?? "?")} processed.{result.next_offset != null ? " More pages remain." : ""}</BfAlert>}</CardContent></Card></div>;
}

function BackupSection({ isPlatformAdmin }: { isPlatformAdmin: boolean }) {
  const { solutionId } = useBifrostContext();
  return <Card>
    <CardHeader><CardTitle>Bifrost Docs backup</CardTitle></CardHeader>
    <CardContent className="grid gap-4 text-sm">
      <p>Create encrypted backups and download completed exports from your Solution.</p>
      {isPlatformAdmin ? solutionId ? <>
        <a className="bds-button bds-button--primary justify-self-start" href={`/solutions/${encodeURIComponent(solutionId)}?tab=exports`}>
          <span>Manage backups</span><span className="bds-button__icon" aria-hidden="true"><ExternalLink size={15} /></span>
        </a>
        <p className="text-muted-foreground">Choose Backup under Export Solution. Include Table data and Solution-owned files for a full Docs backup.</p>
      </> : <p className="text-muted-foreground">Open Docs from its installed Solution to manage backups.</p> : <p className="text-muted-foreground">Backups are managed by a Bifrost platform administrator.</p>}
      <ul className="grid gap-2 list-disc pl-5 text-muted-foreground">
        <li>Includes Docs tables, record links, managed files, and Docs-wide configuration.</li>
        <li>The restore artifact is retained for seven days.</li>
        <li>Accounts, organizations, roles, and integration connections aren't included. Set them up in the destination and reconnect integrations before recovery.</li>
      </ul>
      <p className="text-muted-foreground">Need a portable copy of specific organizations instead? <Link className="underline" to="/exports">Export organizations</Link> as CSV files with document HTML and attachments.</p>
    </CardContent>
  </Card>;
}

const navigationLabels: Record<string, string> = { passwords: "Passwords", locations: "Locations", documents: "Documents", domains: "Domains", "ssl-certificates": "SSL certificates", racks: "Racks" };

function NavigationSettingsSection() {
  const readNavigation = useWorkflowMutation<DocsNavigation>(NAVIGATION_WORKFLOW);
  const saveNavigation = useWorkflowMutation<DocsNavigation>(SAVE_NAVIGATION_WORKFLOW);
  const [navigation, setNavigation] = useState<DocsNavigation | null>(null);
  const [assetLabels, setAssetLabels] = useState<Record<string, { name: string; icon: unknown }>>({});
  const [newSection, setNewSection] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const load = useCallback(async () => {
    setLoading(true); setError("");
    try {
      const [layout, assetTypes] = await Promise.all([readNavigation.mutate(), queryAllPages(tables.query, "docs-flexible-asset-types", { order_by: "name", order_dir: "asc" })]);
      const labels = Object.fromEntries((assetTypes ?? []).flatMap((row) => {
        const name = typeof row.data?.name === "string" ? row.data.name.trim() : "";
        return name ? [[`asset:${row.id}`, { name, icon: row.data?.icon }]] : [];
      }));
      setAssetLabels(labels);
      setNavigation(reconcileNavigation(normalizeNavigation(layout), [...Object.keys(navigationLabels), ...Object.keys(labels)]));
    } catch (failure) { setError(errorText(failure)); }
    finally { setLoading(false); }
    // The workflow hooks provide stable mutate functions; retry explicitly instead of refetching on render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => { void load(); }, [load]);
  const canEdit = navigation?.can_edit === true;
  const update = (next: DocsNavigation) => { if (canEdit) setNavigation(next); };
  const itemName = (item: string) => assetLabels[item]?.name ?? navigationLabels[item] ?? item.replace(/^asset:/, "Asset ");
  const addSection = () => {
    const name = newSection.trim(); if (!navigation || !name) return;
    const id = typeof crypto?.randomUUID === "function" ? crypto.randomUUID() : `section-${Date.now()}`;
    update({ ...navigation, sections: [...navigation.sections, { id, name, items: [] }] }); setNewSection("");
  };
  const save = async () => {
    if (!navigation) return;
    setError("");
    try {
      const saved = normalizeNavigation(await saveNavigation.mutate({ sections: navigation.sections, unsectioned: navigation.unsectioned }));
      setNavigation(saved);
      window.dispatchEvent(new CustomEvent(NAVIGATION_UPDATED_EVENT, { detail: saved }));
    }
    catch (failure) { setError(errorText(failure)); }
  };
  if (loading) return <p className="text-sm text-muted-foreground">Loading navigation…</p>;
  if (!navigation) return <BfAlert tone="danger" title="Navigation is unavailable">{error || "Try again to load navigation settings."}<div className="mt-2"><BfButton variant="secondary" onClick={() => void load()}>Retry</BfButton></div></BfAlert>;
  return <div className="grid gap-4">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <h2 className="text-xl font-semibold">Navigation sections</h2>
        <p className="text-sm text-muted-foreground">Drag sections and items to reorder them. Select a section name to rename it.</p>
      </div>
      {canEdit && <BfButton onClick={() => void save()} disabled={saveNavigation.loading}>{saveNavigation.loading ? "Saving…" : "Save navigation"}</BfButton>}
    </div>
    {!canEdit && <BfAlert tone="warning" title="Provider administration required">Only a provider administrator can change the shared navigation layout.</BfAlert>}
    {error && <BfAlert tone="danger" title="Navigation could not be saved">{error}</BfAlert>}
    <NavigationOrder layout={navigation} onChange={update} itemName={itemName} itemIcon={key => assetLabels[key]?.icon} />
    {canEdit && <div className="flex flex-wrap items-end gap-2">
      <div className="min-w-52 flex-1"><BfTextField label="New section name" value={newSection} onChange={(event) => setNewSection(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); addSection(); } }} /></div>
      <BfButton variant="secondary" onClick={addSection} disabled={!newSection.trim()}>Add section</BfButton>
    </div>}
  </div>;

}
function UnknownSettingsSection() { return <BfAlert tone="warning" title="Unknown settings section">Choose one of the settings sections in the navigation.</BfAlert>; }

function SettingsLayout({ isPlatformAdmin }: { isPlatformAdmin: boolean }) {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const sections = [...SECTIONS, { path: "/settings/integration-sources", label: "Integration sources" }];
  const selectedSection = sections.find((section) => section.path === normalizeSettingsPath(pathname))?.path ?? "";
  return <div className="docs-page">
    <section className="page-heading"><div><p className="section-kicker">Administration</p><h1>Settings</h1><p>Access, IT Glue, asset types, navigation, knowledge, and recovery for Bifrost Docs.</p></div></section>
    <div className="settings-layout">
      <nav aria-label="Settings sections" className="settings-nav">
        <div className="settings-nav__compact">
          <BfSelect label="Settings section" value={selectedSection} onValueChange={(path) => { if (path) navigate(path); }} options={[...(!selectedSection ? [{ value: "", label: "Choose a section" }] : []), ...sections.map((section) => ({ value: section.path, label: section.label }))]} />
        </div>
        <div className="settings-nav__links">{sections.map((section) => <NavLink key={section.path} to={section.path} className={({ isActive }) => cn("block rounded-md px-3 py-2 text-sm font-medium transition-colors", isActive ? "bg-sidebar-accent text-sidebar-accent-foreground" : "text-muted-foreground hover:text-foreground hover:bg-muted")}>{section.label}</NavLink>)}</div>
      </nav>
      <div className="min-w-0"><Routes>
        <Route index element={<Navigate to="access" replace />} />
        <Route path="access" element={<AccessSettings />} />
        <Route path="staff" element={<StaffAccessSettings />} />
        <Route path="itglue" element={<ItGlueSettings />} />
        <Route path="configuration-types" element={<Navigate to="/settings/custom-asset-types" replace />} />
        <Route path="configuration-statuses" element={<Navigate to="/settings/custom-asset-types" replace />} />
        <Route path="custom-asset-types" element={<CustomAssetTypesSection />} />
        <Route path="integration-sources" element={<IntegrationSourcesSection />} />
        <Route path="navigation" element={<NavigationSettingsSection />} />
        <Route path="knowledge" element={<KnowledgeSection />} />
        <Route path="backup" element={<BackupSection isPlatformAdmin={isPlatformAdmin} />} />
        <Route path="ai" element={<Navigate to="../knowledge" replace />} />
        <Route path="exports" element={<Navigate to="../backup" replace />} />
        <Route path="*" element={<UnknownSettingsSection />} />
      </Routes></div>
    </div>
  </div>;
}
export function SettingsRoutes({ isAdmin, isPlatformAdmin = false }: { isAdmin: boolean; isPlatformAdmin?: boolean }) { return isAdmin ? <SettingsLayout isPlatformAdmin={isPlatformAdmin} /> : <div className="route-state"><BfAlert tone="warning" title="Settings require administration access">A Bifrost Docs Administrator can manage access, asset types, knowledge, and recovery.</BfAlert></div>; }
