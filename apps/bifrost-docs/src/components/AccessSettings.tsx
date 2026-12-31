import { useCallback, useEffect, useMemo, useState } from "react";
import { tables, useWorkflowMutation } from "@/lib/data";
import { queryAllPages, type TableQuery } from "@/lib/table-query";
import { Check, Loader2, Pencil, Plus, RotateCcw, Search, Trash2, UserRound, Users } from "lucide-react";
import { BfAlert } from "@/components/bifrost/BfAlert";
import { BfButton } from "@/components/bifrost/BfButton";
import { BfCombobox } from "@/components/bifrost/BfCombobox";
import { BfChip } from "@/components/bifrost/BfChip";
import { BfDataTable, type BfDataColumn } from "@/components/bifrost/BfDataTable";
import { BfDialog } from "@/components/bifrost/BfDialog";
import { BfTextField } from "@/components/bifrost/BfField";
import { BfSelect } from "@/components/bifrost/BfSelect";
import { BfCheckbox, BfSwitch } from "@/components/bifrost/BfSelection";
import { useDocsSettings } from "@/lib/docs-settings";
import "./AccessSettings.css";
import { RoleMatrix } from "./RoleMatrix";

type Grant = { principal_kind: "organization" | "user"; principal_id: string; principal_label: string; type_keys: string[] };
type Person = { id: string; name: string; email?: string };
const CORE = [{ key: "documents", label: "Documents" }, { key: "passwords", label: "Passwords" }, { key: "locations", label: "Locations" }, { key: "domains", label: "Domains" }, { key: "ssl-certificates", label: "SSL certificates" }, { key: "racks", label: "Racks" }];
const ALL_ASSETS = "flexible-assets:*";
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);

/** One row per organization's copy of a asset type; `key` identifies the shared source type. */
export type AssetTypeRow = { id: string; name: string; organizationId: string; key: string };
type AssetTypeGroup = { key: string; name: string; typeIds: string[] };

/** Every asset type row, across all pages (each organization has its own copy of an IT Glue type). */
export async function loadAssetTypeRows(): Promise<AssetTypeRow[]> {
  const rows = await queryAllPages(tables.query as TableQuery, "docs-flexible-asset-types", { order_by: "name", order_dir: "asc" });
  return (rows ?? []).map(row => {
    const data = row.data ?? {};
    const sourceId = String(data.source_id ?? "").trim();
    const key = String(data.source_system ?? "").toLowerCase() === "itglue" && sourceId ? `itglue:${sourceId}` : row.id;
    return { id: row.id, name: String(data.name ?? "").trim() || "Asset", organizationId: String(data.organization_id ?? ""), key };
  });
}

/** One chip per shared type; limited to one organization's copies when `organizationId` is given. */
export function groupAssetTypes(rows: AssetTypeRow[], organizationId?: string): AssetTypeGroup[] {
  const groups = new Map<string, AssetTypeGroup>();
  for (const row of rows) {
    // Shared types carry no organization; only legacy per-organization copies are filtered.
    if (organizationId && row.organizationId && row.organizationId !== organizationId) continue;
    const group = groups.get(row.key);
    if (group) group.typeIds.push(row.id); else groups.set(row.key, { key: row.key, name: row.name, typeIds: [row.id] });
  }
  return [...groups.values()].sort((left, right) => left.name.localeCompare(right.name));
}

export function TypePicker({ value, onChange, assetTypes, organizationId }: { value: Set<string>; onChange: (next: Set<string>) => void; assetTypes: AssetTypeRow[]; organizationId?: string }) {
  const groups = useMemo(() => groupAssetTypes(assetTypes, organizationId), [assetTypes, organizationId]);
  const toggle = (key: string) => { const next = new Set(value); if (next.has(key)) next.delete(key); else next.add(key); onChange(next); };
  const toggleGroup = (group: AssetTypeGroup, on: boolean) => { const next = new Set(value); for (const id of group.typeIds) { if (on) next.delete(id); else next.add(id); } onChange(next); };
  const allAssets = value.has(ALL_ASSETS);
  return <div className="type-picker">
    <div className="type-picker__group">{CORE.map(item => <label key={item.key} className={`type-chip${value.has(item.key) ? " is-on" : ""}`}><input type="checkbox" checked={value.has(item.key)} onChange={() => toggle(item.key)} />{value.has(item.key) && <Check size={13} aria-hidden="true" />}{item.label}</label>)}</div>
    <div className="type-picker__group"><label className={`type-chip${allAssets ? " is-on" : ""}`}><input type="checkbox" checked={allAssets} onChange={() => toggle(ALL_ASSETS)} />{allAssets && <Check size={13} aria-hidden="true" />}All assets</label>
      {!allAssets && groups.map(group => { const on = group.typeIds.some(id => value.has(id)); return <label key={group.key} className={`type-chip is-asset${on ? " is-on" : ""}`}><input type="checkbox" checked={on} onChange={() => toggleGroup(group, on)} />{on && <Check size={13} aria-hidden="true" />}{group.name}</label>; })}
    </div>
  </div>;
}

export function typeSummary(keys: string[], assetNames: Map<string, string>) {
  if ([...CORE.map(item => item.key), ALL_ASSETS].every(key => keys.includes(key))) return "All record types";
  return [...new Set(keys.map(key => key === ALL_ASSETS ? "All assets" : CORE.find(item => item.key === key)?.label ?? assetNames.get(key) ?? "Asset"))].join(", ") || "No record types";
}

export const CUSTOMER_ACCESS_WORKFLOWS = {
  defaults: "functions/access.py::docs_customer_access_defaults",
  setDefault: "functions/access.py::docs_set_customer_default",
  useDefault: "functions/access.py::docs_use_customer_default",
  reset: "functions/access.py::docs_reset_customer_access",
  overview: "functions/access.py::docs_access_overview",
  set: "functions/access.py::docs_set_access",
} as const;

export type CustomerOrg = { id: string; name: string; mode: "default" | "custom"; type_keys: string[] };

/** Customer record-type access: one default for every organization, per-organization overrides, and personal grants. */
export function AccessSettings() {
  const defaults = useWorkflowMutation<{ default_types: string[]; organizations: CustomerOrg[] }>(CUSTOMER_ACCESS_WORKFLOWS.defaults);
  const setDefault = useWorkflowMutation<{ applied_to: number }>(CUSTOMER_ACCESS_WORKFLOWS.setDefault);
  const reset = useWorkflowMutation<{ organizations: number; personal_grants_removed: number }>(CUSTOMER_ACCESS_WORKFLOWS.reset);
  const [defaultTypes, setDefaultTypes] = useState<string[]>([]);
  const [orgs, setOrgs] = useState<CustomerOrg[]>([]);
  const [assetTypes, setAssetTypes] = useState<AssetTypeRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  const [search, setSearch] = useState("");
  const [mode, setMode] = useState("");
  const [editingDefault, setEditingDefault] = useState<Set<string> | null>(null);
  const [resetOpen, setResetOpen] = useState(false);
  const [resetPersonal, setResetPersonal] = useState(false);
  const [editing, setEditing] = useState<CustomerOrg | null>(null);

  const load = useCallback(async () => {
    setLoading(true); setError("");
    try {
      const [result, types] = await Promise.all([
        defaults.mutate({}),
        loadAssetTypeRows(),
      ]);
      setDefaultTypes(result?.default_types ?? []); setOrgs(result?.organizations ?? []);
      setAssetTypes(types);
    } catch (failure) { setError(errorText(failure)); } finally { setLoading(false); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => { void load(); }, [load]);

  const assetNames = useMemo(() => new Map(assetTypes.map(type => [type.id, type.name])), [assetTypes]);
  const rows = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return orgs.filter(org => (!mode || org.mode === mode) && (!needle || org.name.toLowerCase().includes(needle)));
  }, [orgs, search, mode]);
  const custom = orgs.filter(org => org.mode === "custom").length;

  async function saveDefault() {
    if (!editingDefault) return;
    setError(""); setSaved("");
    try { const result = await setDefault.mutate({ type_keys: [...editingDefault] }); setEditingDefault(null); setSaved(`Customer default saved and applied to ${result?.applied_to ?? 0} organizations.`); await load(); }
    catch (failure) { setError(errorText(failure)); }
  }
  async function resetAll() {
    setError(""); setSaved("");
    try {
      const result = await reset.mutate({ remove_personal_grants: resetPersonal });
      setResetOpen(false); setResetPersonal(false);
      setSaved(`${result?.organizations ?? 0} organizations now use the customer default${resetPersonal ? `; ${result?.personal_grants_removed ?? 0} personal grants removed` : ""}.`);
      await load();
    } catch (failure) { setError(errorText(failure)); }
  }

  const columns: BfDataColumn<CustomerOrg>[] = [
    { id: "name", header: "Organization", accessor: org => org.name, sortValue: org => org.name, sortable: true, width: "34%" },
    { id: "mode", header: "Access", cell: org => <BfChip tone={org.mode === "default" ? "neutral" : "info"}>{org.mode === "default" ? "Default" : "Custom"}</BfChip>, sortValue: org => org.mode, sortable: true, width: "14%" },
    { id: "types", header: "Record types", cell: org => { const text = typeSummary(org.type_keys, assetNames); return <span title={text}>{text}</span>; }, width: "42%" },
    { id: "edit", header: <span className="sr-only">Actions</span>, align: "end", width: "10%",
      cell: org => <BfButton variant="ghost" icon={<Pencil size={14} />} aria-label={`Edit access for ${org.name}`} onClick={(event) => { event.stopPropagation(); setSaved(""); setEditing(org); }}>Edit</BfButton> },
  ];

  return <div className="access-settings">
    <p className="access-settings__intro">Customer users see the record types their organization gets, plus anything granted to them personally. Organizations use the customer default unless you customize them. Provider staff are managed in Staff access.</p>
    <section className="access-card" aria-labelledby="access-default">
      <header>
        <h2 id="access-default"><Users size={15} aria-hidden="true" />Customer default</h2>
        {!editingDefault && <span className="access-list__buttons">
          <BfButton variant="secondary" icon={<RotateCcw size={14} />} disabled={loading || !orgs.length} onClick={() => setResetOpen(true)}>Reset all organizations</BfButton>
          <BfButton variant="secondary" icon={<Pencil size={14} />} disabled={loading} onClick={() => setEditingDefault(new Set(defaultTypes))}>Edit</BfButton>
        </span>}
      </header>
      {editingDefault ? <>
        <TypePicker value={editingDefault} onChange={setEditingDefault} assetTypes={assetTypes} />
        <div className="access-list__buttons"><BfButton variant="secondary" disabled={setDefault.loading} onClick={() => setEditingDefault(null)}>Cancel</BfButton><BfButton disabled={setDefault.loading} icon={setDefault.loading ? <Loader2 className="spin" size={14} /> : undefined} onClick={() => void saveDefault()}>Save and apply</BfButton></div>
      </> : <p className="access-default__summary">{loading && !orgs.length ? "Loading…" : <><strong>{typeSummary(defaultTypes, assetNames)}</strong><span>{`${orgs.length - custom} of ${orgs.length} organizations use the default · ${custom} customized`}</span></>}</p>}
    </section>
    <BfDataTable<CustomerOrg>
      className="staff-table"
      ariaLabel="Customer organizations"
      caption={`${orgs.length} organizations`}
      rows={rows}
      columns={columns}
      getRowId={org => org.id}
      loading={loading && !orgs.length}
      defaultSort={{ columnId: "name", direction: "ascending" }}
      onRowActivate={org => { setSaved(""); setEditing(org); }}
      maxHeight="none"
      minWidth="640px"
      toolbar={<div className="staff-table__filters">
        <BfTextField label="Search" placeholder="Organization name" leadingIcon={<Search size={14} />} value={search} onChange={event => setSearch(event.target.value)} />
        <BfSelect label="Access" value={mode} onValueChange={setMode} options={[{ value: "", label: "All" }, { value: "default", label: "Default" }, { value: "custom", label: "Custom" }]} />
      </div>}
      emptyState={{ title: "No matching organizations", description: "Try a different name or filter." }}
    />
    {saved && <p role="status" className="access-settings__saved"><Check size={14} aria-hidden="true" />{saved}</p>}
    {error && <BfAlert tone="danger" title="Access could not be saved">{error}</BfAlert>}
    <RoleMatrix audience="Customer" />
    {resetOpen && <BfDialog open onOpenChange={next => { if (!next && !reset.loading) setResetOpen(false); }} title="Reset every organization to the default?"
      description={`All ${orgs.length} customer organizations will get the customer default (${typeSummary(defaultTypes, assetNames)}). ${custom} customized organizations lose their custom types.`}
      footer={<><BfButton variant="secondary" disabled={reset.loading} onClick={() => setResetOpen(false)}>Cancel</BfButton><BfButton variant="danger" disabled={reset.loading} icon={reset.loading ? <Loader2 className="spin" size={14} /> : <RotateCcw size={14} />} onClick={() => void resetAll()}>Reset all organizations</BfButton></>}>
      <BfCheckbox checked={resetPersonal} onChange={setResetPersonal}>Also remove personal grants (additional access for individual people)</BfCheckbox>
    </BfDialog>}
    {editing && <OrganizationAccessDialog org={editing} defaultTypes={defaultTypes} assetTypes={assetTypes} assetNames={assetNames} onClose={() => setEditing(null)} onSaved={async message => { setSaved(message); await load(); }} />}
  </div>;
}

/** One organization: follow the default or customize, plus personal grants. */
function OrganizationAccessDialog({ org, defaultTypes, assetTypes, assetNames, onClose, onSaved }: { org: CustomerOrg; defaultTypes: string[]; assetTypes: AssetTypeRow[]; assetNames: Map<string, string>; onClose: () => void; onSaved: (message: string) => Promise<void> }) {
  const overview = useWorkflowMutation<{ grants: Grant[]; users: Person[] }>(CUSTOMER_ACCESS_WORKFLOWS.overview);
  const setAccess = useWorkflowMutation(CUSTOMER_ACCESS_WORKFLOWS.set);
  const useDefault = useWorkflowMutation(CUSTOMER_ACCESS_WORKFLOWS.useDefault);
  const [followDefault, setFollowDefault] = useState(org.mode === "default");
  const [types, setTypes] = useState<Set<string>>(new Set(org.type_keys));
  const [grants, setGrants] = useState<Grant[]>([]);
  const [people, setPeople] = useState<Person[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [adding, setAdding] = useState<{ id: string; label: string; types: Set<string> } | null>(null);
  const [editing, setEditing] = useState("");
  const [editTypes, setEditTypes] = useState<Set<string>>(new Set());
  const busy = setAccess.loading || useDefault.loading;

  const load = useCallback(async () => {
    setLoading(true);
    try { const result = await overview.mutate({ organization_id: org.id }); setGrants((result?.grants ?? []).filter(grant => grant.principal_kind === "user")); setPeople(result?.users ?? []); }
    catch (failure) { setError(errorText(failure)); } finally { setLoading(false); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [org.id]);
  useEffect(() => { void load(); }, [load]);

  async function grant(id: string, label: string, keys: Set<string>) {
    setError("");
    try { await setAccess.mutate({ organization_id: org.id, principal_kind: "user", principal_id: id, principal_label: label, type_keys: [...keys] }); await load(); return true; }
    catch (failure) { setError(errorText(failure)); return false; }
  }
  async function save() {
    setError("");
    try {
      if (followDefault) await useDefault.mutate({ organization_id: org.id });
      else await setAccess.mutate({ organization_id: org.id, principal_kind: "organization", principal_id: org.id, principal_label: "Everyone", type_keys: [...types] });
      onClose(); await onSaved(`Access saved for ${org.name}.`);
    } catch (failure) { setError(errorText(failure)); }
  }

  return <BfDialog drawer open onOpenChange={next => { if (!next && !busy) onClose(); }} title={`Access for ${org.name}`} description="Record types everyone in this organization sees, plus additional access for individual people."
    footer={<><BfButton variant="secondary" disabled={busy} onClick={onClose}>Cancel</BfButton><BfButton disabled={busy} icon={busy ? <Loader2 className="spin" size={14} /> : undefined} onClick={() => void save()}>Save</BfButton></>}>
    <div className="staff-dialog">
      <BfSwitch checked={followDefault} onChange={next => { setFollowDefault(next); if (!next && org.mode === "default") setTypes(new Set(defaultTypes)); }} label="Use the customer default" description={followDefault ? typeSummary(defaultTypes, assetNames) : "Choose this organization's record types below."} />
      {!followDefault && <TypePicker value={types} onChange={setTypes} assetTypes={assetTypes} organizationId={org.id} />}
      <div className="access-dialog__section">
        <header><h3><UserRound size={14} aria-hidden="true" />Additional access</h3>{!adding && <BfButton variant="ghost" icon={<Plus size={14} />} onClick={() => setAdding({ id: "", label: "", types: new Set(["passwords"]) })}>Grant access</BfButton>}</header>
        {loading ? <p className="access-settings__muted"><Loader2 className="spin" size={14} />Loading…</p> : !grants.length && !adding ? <p className="access-settings__muted">No one has access beyond the organization's.</p> : null}
        <ul className="access-list">{grants.map(item => <li key={item.principal_id}>
          <div className="access-list__who"><span><strong>{item.principal_label}</strong></span></div>
          {editing === item.principal_id ? <div className="access-list__edit"><TypePicker value={editTypes} onChange={setEditTypes} assetTypes={assetTypes} organizationId={org.id} /><div className="access-list__buttons"><BfButton variant="secondary" onClick={() => setEditing("")}>Cancel</BfButton><BfButton disabled={busy} onClick={async () => { if (await grant(item.principal_id, item.principal_label, editTypes)) setEditing(""); }}>Save</BfButton></div></div>
            : <><span className="access-list__types">{typeSummary(item.type_keys, assetNames)}</span><span className="access-list__buttons"><BfButton variant="ghost" onClick={() => { setEditing(item.principal_id); setEditTypes(new Set(item.type_keys)); }}>Edit</BfButton><BfButton variant="ghost" className="is-destructive" aria-label={`Remove access for ${item.principal_label}`} icon={<Trash2 size={14} />} disabled={busy} onClick={() => void grant(item.principal_id, item.principal_label, new Set())} /></span></>}
        </li>)}</ul>
        {adding && <div className="access-add">
          <BfCombobox label="Person" placeholder={people.length ? "Choose a person" : "No users in this organization yet"} searchPlaceholder="Search people" options={people.map(person => ({ value: person.id, label: person.name, description: person.email }))} value={adding.id} onValueChange={id => setAdding({ ...adding, id, label: people.find(person => person.id === id)?.name ?? id })} />
          <TypePicker value={adding.types} onChange={next => setAdding({ ...adding, types: next })} assetTypes={assetTypes} organizationId={org.id} />
          <div className="access-list__buttons"><BfButton variant="secondary" onClick={() => setAdding(null)}>Cancel</BfButton><BfButton disabled={!adding.id || !adding.types.size || busy} onClick={async () => { if (await grant(adding.id, adding.label || adding.id, adding.types)) setAdding(null); }}>Grant</BfButton></div>
        </div>}
      </div>
      {error && <BfAlert tone="danger" title="Access could not be saved">{error}</BfAlert>}
    </div>
  </BfDialog>;
}

export function ItGlueSettings() {
  const { settings, update } = useDocsSettings();
  const [busy, setBusy] = useState(false); const [error, setError] = useState("");
  return <section className="access-card">
    <header><h2>IT Glue links</h2></header>
    <p className="access-settings__intro">While IT Glue remains the source of truth, records link back to their IT Glue pages. Turn this off at cutover: links and “Open in IT Glue” actions disappear everywhere, and stored source references are kept only as provenance.</p>
    <BfSwitch label="Show IT Glue links" description={settings.itglueLinksEnabled ? "Links to IT Glue are visible." : "IT Glue links are hidden."} checked={settings.itglueLinksEnabled} onChange={async checked => { setBusy(true); setError(""); try { await update({ itglueLinksEnabled: checked }); } catch (failure) { setError(errorText(failure)); } finally { setBusy(false); } }} />
    {busy && <p className="access-settings__muted"><Loader2 className="spin" size={14} /> Saving…</p>}
    {error && <BfAlert tone="danger" title="Setting could not be saved">{error}</BfAlert>}
  </section>;
}
