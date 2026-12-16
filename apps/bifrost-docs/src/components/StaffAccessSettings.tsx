import { useCallback, useEffect, useMemo, useState } from "react";
import { Check, Loader2, Pencil, Search } from "lucide-react";
import { useWorkflowMutation } from "@/lib/data";
import { BfAlert } from "@/components/bifrost/BfAlert";
import { BfButton } from "@/components/bifrost/BfButton";
import { BfChip } from "@/components/bifrost/BfChip";
import { BfMultiSelect } from "@/components/bifrost/BfCombobox";
import { BfDataTable, type BfDataColumn } from "@/components/bifrost/BfDataTable";
import { BfDialog } from "@/components/bifrost/BfDialog";
import { BfTextField } from "@/components/bifrost/BfField";
import { BfSelect } from "@/components/bifrost/BfSelect";
import { BfSwitch } from "@/components/bifrost/BfSelection";
import { useDocsOrganizations } from "@/components/layout/useDocsOrganizations";
import { loadAssetTypeRows, TypePicker, typeSummary, type AssetTypeRow } from "./AccessSettings";
import { RoleMatrix } from "./RoleMatrix";
import "./AccessSettings.css";

export const STAFF_WORKFLOWS = {
  overview: "functions/staff_access.py::docs_staff_access_overview",
  set: "functions/staff_access.py::docs_set_staff_access",
} as const;

export type StaffMember = { id: string; name: string; email?: string; role: string | null; unlimited: boolean; type_keys: string[] | null; organization_ids: string[] | null };
type Draft = { limitTypes: boolean; types: Set<string>; limitOrgs: boolean; orgs: string[] };
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);
export const ROLE_LABEL: Record<string, string> = { "Bifrost Docs Administrator": "Administrator", "Bifrost Docs Editor": "Editor", "Bifrost Docs Reader": "Reader", "Platform administrator": "Platform admin" };
const roleLabel = (person: StaffMember) => person.role ? ROLE_LABEL[person.role] ?? person.role : "No Docs role";

/** Provider staff in one table (IT Glue's Users page): role, record types and organizations, edited in a dialog. */
export function StaffAccessSettings() {
  const { organizations } = useDocsOrganizations();
  const overview = useWorkflowMutation<{ staff: StaffMember[] }>(STAFF_WORKFLOWS.overview);
  const setAccess = useWorkflowMutation(STAFF_WORKFLOWS.set);
  const [staff, setStaff] = useState<StaffMember[]>([]);
  const [assetTypes, setAssetTypes] = useState<AssetTypeRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  const [search, setSearch] = useState("");
  const [role, setRole] = useState("");
  const [editing, setEditing] = useState<StaffMember | null>(null);
  const [dialogError, setDialogError] = useState("");
  const [draft, setDraft] = useState<Draft>({ limitTypes: false, types: new Set(), limitOrgs: false, orgs: [] });

  const load = useCallback(async () => {
    setLoading(true); setError("");
    try {
      const [result, types] = await Promise.all([
        overview.mutate({}),
        loadAssetTypeRows(),
      ]);
      setStaff(result?.staff ?? []);
      setAssetTypes(types);
    } catch (failure) { setError(errorText(failure)); } finally { setLoading(false); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => { void load(); }, [load]);

  const assetNames = useMemo(() => new Map(assetTypes.map(type => [type.id, type.name])), [assetTypes]);
  const orgNames = useMemo(() => new Map(organizations.map(org => [org.id, org.name])), [organizations]);
  const roles = useMemo(() => [...new Set(staff.map(roleLabel))].sort(), [staff]);
  const rows = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return staff.filter(person => (!role || roleLabel(person) === role) && (!needle || `${person.name} ${person.email ?? ""}`.toLowerCase().includes(needle)));
  }, [staff, search, role]);

  function startEdit(person: StaffMember) {
    if (person.unlimited) return;
    setEditing(person); setSaved(""); setDialogError("");
    setDraft({ limitTypes: person.type_keys !== null, types: new Set(person.type_keys ?? []), limitOrgs: person.organization_ids !== null, orgs: person.organization_ids ?? [] });
  }
  async function save() {
    if (!editing) return;
    setDialogError("");
    try {
      await setAccess.mutate({ user_id: editing.id, type_keys: draft.limitTypes ? [...draft.types] : null, organization_ids: draft.limitOrgs ? draft.orgs : null });
      setSaved(`Access saved for ${editing.name}.`); setEditing(null); await load();
    } catch (failure) { setDialogError(errorText(failure)); }
  }

  const orgCell = (person: StaffMember) => {
    if (person.unlimited || person.organization_ids === null) return <span>All organizations</span>;
    const names = person.organization_ids.map(id => orgNames.get(id) ?? "Organization");
    if (!names.length) return <span className="access-settings__warn">None</span>;
    return <span title={names.join(", ")}>{names.length <= 2 ? names.join(", ") : `${names.slice(0, 2).join(", ")} +${names.length - 2}`}</span>;
  };
  const typeCell = (person: StaffMember) => {
    if (person.unlimited || person.type_keys === null) return <span>All record types</span>;
    if (!person.type_keys.length) return <span className="access-settings__warn">None</span>;
    const text = typeSummary(person.type_keys, assetNames);
    return <span title={text}>{text}</span>;
  };
  const columns: BfDataColumn<StaffMember>[] = [
    { id: "name", header: "Name", cell: person => <span className="staff-table__who"><strong>{person.name}</strong>{person.email && <small>{person.email}</small>}</span>, sortValue: person => person.name, sortable: true, width: "26%" },
    { id: "role", header: "Role", cell: person => <BfChip tone={!person.role ? "warning" : person.unlimited ? "info" : "neutral"}>{roleLabel(person)}</BfChip>, sortValue: roleLabel, sortable: true, width: "15%" },
    { id: "types", header: "Record types", cell: typeCell, width: "27%" },
    { id: "orgs", header: "Organizations", cell: orgCell, width: "22%" },
    { id: "edit", header: <span className="sr-only">Actions</span>, align: "end", width: "10%",
      cell: person => person.unlimited ? <span className="access-settings__muted" title="Administrators always have full access">Full access</span>
        : <BfButton variant="ghost" icon={<Pencil size={14} />} aria-label={`Edit access for ${person.name}`} onClick={(event) => { event.stopPropagation(); startEdit(person); }}>Edit</BfButton> },
  ];

  const limited = staff.filter(person => !person.unlimited && (person.type_keys !== null || person.organization_ids !== null)).length;
  return <div className="access-settings">
    <p className="access-settings__intro">Staff see every organization and record type until you limit them. Administrators always have full access. Roles are assigned in Bifrost.</p>
    <BfDataTable<StaffMember>
      className="staff-table"
      ariaLabel="Staff access"
      caption={`${staff.length} staff · ${limited} limited`}
      rows={rows}
      columns={columns}
      getRowId={person => person.id}
      loading={loading && !staff.length}
      defaultSort={{ columnId: "name", direction: "ascending" }}
      onRowActivate={startEdit}
      maxHeight="none"
      minWidth="760px"
      toolbar={<div className="staff-table__filters">
        <BfTextField label="Search" placeholder="Name or email" leadingIcon={<Search size={14} />} value={search} onChange={event => setSearch(event.target.value)} />
        <BfSelect label="Role" value={role} onValueChange={setRole} options={[{ value: "", label: "All roles" }, ...roles.map(label => ({ value: label, label }))]} />
      </div>}
      emptyState={{ title: "No matching staff", description: "Try a different name or role." }}
      error={error && !editing ? { title: "Staff access could not load", description: error, onRetry: () => void load() } : undefined}
    />
    {saved && <p role="status" className="access-settings__saved"><Check size={14} aria-hidden="true" />{saved}</p>}
    <RoleMatrix audience="Provider" />
    {editing && <BfDialog drawer open onOpenChange={next => { if (!next && !setAccess.loading) setEditing(null); }} title={`Access for ${editing.name}`} description={`${roleLabel(editing)} · leave a switch off for full access in that dimension.`}
      footer={<><BfButton variant="secondary" disabled={setAccess.loading} onClick={() => setEditing(null)}>Cancel</BfButton><BfButton disabled={setAccess.loading} icon={setAccess.loading ? <Loader2 className="spin" size={14} /> : undefined} onClick={() => void save()}>Save</BfButton></>}>
      <div className="staff-dialog">
        <BfSwitch checked={draft.limitTypes} onChange={limitTypes => setDraft({ ...draft, limitTypes })} label="Limit record types" description={draft.limitTypes ? "Only the types checked below." : "All record types."} />
        {draft.limitTypes && <TypePicker value={draft.types} onChange={types => setDraft({ ...draft, types })} assetTypes={assetTypes} />}
        <BfSwitch checked={draft.limitOrgs} onChange={limitOrgs => setDraft({ ...draft, limitOrgs })} label="Limit organizations" description={draft.limitOrgs ? "Only the organizations chosen below." : "All organizations, including ones added later."} />
        {draft.limitOrgs && <BfMultiSelect label="Organizations" value={draft.orgs} onValueChange={orgs => setDraft({ ...draft, orgs })} placeholder="Choose organizations" searchPlaceholder="Search organizations" maxDisplayedItems={4}
          options={organizations.map(org => ({ value: org.id, label: org.name }))} />}
        {dialogError && <BfAlert tone="danger" title="Access could not be saved">{dialogError}</BfAlert>}
      </div>
    </BfDialog>}
  </div>;
}
