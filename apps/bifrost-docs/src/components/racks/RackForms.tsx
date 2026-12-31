import { useMemo, useState, type FormEvent, type ReactNode } from "react";
import { Pencil, Plus, Trash2, X } from "lucide-react";
import { BfAlert } from "@/components/bifrost/BfAlert";
import { BfButton } from "@/components/bifrost/BfButton";
import { BfCombobox } from "@/components/bifrost/BfCombobox";
import { BfDialog } from "@/components/bifrost/BfDialog";
import { BfTextField, BfTextarea } from "@/components/bifrost/BfField";
import { BfCheckbox } from "@/components/bifrost/BfSelection";
import { BfSelect } from "@/components/bifrost/BfSelect";
import { RelationshipField } from "@/components/RelationshipField";
import { tables, useWorkflowMutation } from "@/lib/data";
import {
  CABLE_COLORS, CABLE_KINDS, CABLE_STATUSES, DEVICE_ROLES, DEVICE_STATUSES, GENERIC_HARDWARE, PORT_KINDS, RACK_STATUSES, RACK_WORKFLOWS,
  cablesByPort, compressPorts, defaultCableKind, expandPorts, farEnd, labelOf, openPositions, portKey, portsConnect, positionLabel,
  type Cable, type Face, type Hardware, type HardwareType, type PortKind, type PortPattern, type Rack, type RackDevice,
} from "@/lib/racks";
import type { RackData } from "@/lib/useRackData";

const NONE = "none";
const text = (value: string) => value.trim() || null;
const number = (value: string) => value.trim() ? Number(value) : null;
const show = (value: string | number | null | undefined) => value === null || value === undefined ? "" : String(value);
export const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);

/** Fields that mean nothing apart: a unit belongs to its rack, a port to its device. */
const TOGETHER = [["rack_id", "position_u", "face"], ["a_device_id", "a_port"], ["b_device_id", "b_port"]];
/** Stored JSON comes back with its keys in another order. */
const canonical = (value: unknown) => JSON.stringify(value ?? null, (_, item) => item && typeof item === "object" && !Array.isArray(item) ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a < b ? -1 : 1)) : item);

/** Only what this edit changed, so a save never undoes someone else's change to another field. */
function changes(original: object | undefined, values: Record<string, unknown>) {
  if (!original) return values;
  const before = original as Record<string, unknown>;
  const changed = new Set(Object.keys(values).filter(key => canonical(values[key]) !== canonical(before[key])));
  for (const group of TOGETHER) if (group.some(key => changed.has(key))) group.forEach(key => changed.add(key));
  return Object.fromEntries(Object.entries(values).filter(([key]) => changed.has(key)));
}

/** One save at a time; a failure stays in the dialog with everything the user typed. */
function useSubmit(ref: string, onSaved: (id: string) => void, editing = "") {
  const workflow = useWorkflowMutation<{ id: string }>(ref);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const submit = async (build: () => Record<string, unknown>) => {
    if (saving) return;
    setSaving(true); setError("");
    try {
      const params = build();
      if (editing && !Object.keys(params.values as object).length) { onSaved(editing); return; }
      const result = await workflow.mutate(params); onSaved(result.id);
    }
    catch (failure) { setError(errorText(failure)); }
    finally { setSaving(false); }
  };
  return { submit, saving, error };
}

function FormDialog({ id, title, description, saving, error, submitLabel, disabled, onClose, onSubmit, children }: {
  id: string; title: string; description?: string; saving: boolean; error: string; submitLabel: string; disabled?: boolean;
  onClose: () => void; onSubmit: () => void; children: ReactNode;
}) {
  return <BfDialog open onOpenChange={open => { if (!open && !saving) onClose(); }} title={title} description={description}
    footer={<><BfButton variant="secondary" disabled={saving} onClick={onClose}>Cancel</BfButton><BfButton type="submit" form={id} disabled={saving || disabled}>{saving ? "Saving…" : submitLabel}</BfButton></>}>
    <form id={id} className="editor-form" onSubmit={(event: FormEvent) => {
      event.preventDefault();
      // React also delivers submits from the record picker's own form, which opens from inside this one.
      if (event.target === event.currentTarget) onSubmit();
    }}>
      {error && <BfAlert tone="danger" title="Could not save">{error}</BfAlert>}
      {children}
    </form>
  </BfDialog>;
}

export function RackDialog({ organizationId, rack, locations, onClose, onSaved }: {
  organizationId: string; rack?: Rack; locations: RackData["locations"]; onClose: () => void; onSaved: (id: string) => void;
}) {
  const [form, setForm] = useState({
    name: rack?.name ?? "", status: rack?.status ?? "active", height: show(rack?.height_u ?? 42), topDown: rack?.top_down ?? false, location: rack?.location_id ?? "",
    room: show(rack?.room), serial: show(rack?.serial_number), tag: show(rack?.asset_tag), power: show(rack?.power_capacity_w), notes: show(rack?.notes),
  });
  const set = (patch: Partial<typeof form>) => setForm(current => ({ ...current, ...patch }));
  const { submit, saving, error } = useSubmit(RACK_WORKFLOWS.saveRack, onSaved, rack?.id);
  const [original] = useState(rack);
  const options = locations.map(item => ({ value: item.id, label: item.name }));
  if (form.location && !options.some(item => item.value === form.location)) options.push({ value: form.location, label: "Unavailable location" });
  return <FormDialog id="rack-form" title={rack ? "Edit rack" : "New rack"} saving={saving} error={error} submitLabel={rack ? "Save rack" : "Create rack"} disabled={!form.name.trim()} onClose={onClose}
    onSubmit={() => submit(() => ({ organization_id: organizationId, ...(rack ? { rack_id: rack.id } : {}), values: changes(original, {
      name: form.name, status: form.status, height_u: number(form.height), top_down: form.topDown, location_id: text(form.location), room: text(form.room),
      serial_number: text(form.serial), asset_tag: text(form.tag), power_capacity_w: number(form.power), notes: text(form.notes),
    }) }))}>
    <div className="editor-grid">
      <BfTextField label="Name" required autoFocus value={form.name} onChange={event => set({ name: event.target.value })} />
      <BfSelect label="Status" options={RACK_STATUSES} value={form.status} onValueChange={status => set({ status })} />
      <BfTextField label="Height in units" type="number" min={1} max={100} required value={form.height} onChange={event => set({ height: event.target.value })} />
      <BfTextField label="Power capacity in watts" type="number" min={0} value={form.power} onChange={event => set({ power: event.target.value })} />
      <BfCombobox label="Location" clearable placeholder="Choose a location" options={options} value={form.location} onValueChange={location => set({ location })} />
      <BfTextField label="Room or row" value={form.room} onChange={event => set({ room: event.target.value })} />
      <BfTextField label="Serial number" value={form.serial} onChange={event => set({ serial: event.target.value })} />
      <BfTextField label="Asset tag" value={form.tag} onChange={event => set({ tag: event.target.value })} />
      <div className="rack-wide"><BfCheckbox checked={form.topDown} onChange={topDown => set({ topDown })}>Number units from the top down</BfCheckbox></div>
      <BfTextarea label="Notes" value={form.notes} onChange={event => set({ notes: event.target.value })} />
    </div>
  </FormDialog>;
}

type HardwareForm = { name: string; role: string; manufacturer: string; model: string; height: string; fullDepth: boolean; watts: string; ports: PortPattern[] };
const hardwareForm = (item?: Hardware): HardwareForm => ({
  name: item?.name ?? "", role: item?.role ?? "server", manufacturer: show(item?.manufacturer), model: show(item?.model), height: show(item?.u_height ?? 1),
  fullDepth: item?.full_depth ?? true, watts: show(item?.power_draw_w), ports: compressPorts(item?.ports ?? []),
});
const hardwareValues = (form: HardwareForm) => ({
  name: form.name, role: form.role, manufacturer: text(form.manufacturer), model: text(form.model), u_height: number(form.height),
  full_depth: form.fullDepth, power_draw_w: number(form.watts), ports: expandPorts(form.ports),
});

function HardwareFields({ form, set, nameLabel = "Name", children }: { form: HardwareForm; set: (patch: Partial<HardwareForm>) => void; nameLabel?: string; children?: ReactNode }) {
  const setPort = (index: number, patch: Partial<PortPattern>) => set({ ports: form.ports.map((port, at) => at === index ? { ...port, ...patch } : port) });
  return <>
    <div className="editor-grid">
      <BfTextField label={nameLabel} required value={form.name} onChange={event => set({ name: event.target.value })} />
      <BfSelect label="Role" options={DEVICE_ROLES} value={form.role} onValueChange={role => set({ role })} />
      <BfTextField label="Manufacturer" value={form.manufacturer} onChange={event => set({ manufacturer: event.target.value })} />
      <BfTextField label="Model" value={form.model} onChange={event => set({ model: event.target.value })} />
      <BfTextField label="Height in units" type="number" min={0} max={100} required hint="0 for side-mounted equipment" value={form.height} onChange={event => set({ height: event.target.value })} />
      <BfTextField label="Power draw in watts" type="number" min={0} value={form.watts} onChange={event => set({ watts: event.target.value })} />
      <div className="rack-wide"><BfCheckbox checked={form.fullDepth} onChange={fullDepth => set({ fullDepth })}>Full depth: blocks the front and rear</BfCheckbox></div>
      {children}
    </div>
    <fieldset className="rack-port-rows"><legend className="bds-field__label">Ports</legend>
      {form.ports.map((port, index) => <div className="rack-port-row" key={index}>
        <BfTextField label="Name or range" placeholder="Gi1/0/[1-48]" value={port.pattern} onChange={event => setPort(index, { pattern: event.target.value })} />
        <BfSelect label="Kind" options={PORT_KINDS} value={port.kind} onValueChange={kind => setPort(index, { kind: kind as PortKind })} />
        <BfButton type="button" variant="ghost" aria-label={`Remove ${port.pattern || "port row"}`} icon={<X size={15} />} onClick={() => set({ ports: form.ports.filter((_, at) => at !== index) })} />
      </div>)}
      <div><BfButton type="button" variant="secondary" icon={<Plus size={15} />} onClick={() => set({ ports: [...form.ports, { pattern: "", kind: "network" }] })}>Add ports</BfButton></div>
    </fieldset>
  </>;
}

const nearest = (positions: number[], wanted: number) => positions.reduce((best, position) => Math.abs(position - wanted) < Math.abs(best - wanted) ? position : best);

export type DevicePlacement = { rack_id: string | null; position_u: number | null; face: Face };

export function DeviceDialog({ organizationId, device, placement, data, onClose, onSaved }: {
  organizationId: string; device?: RackDevice; placement?: DevicePlacement; data: RackData; onClose: () => void; onSaved: (id: string) => void;
}) {
  const [hardware, setHardware] = useState(() => hardwareForm(device));
  const [source, setSource] = useState("");
  const [form, setForm] = useState({
    status: device?.status ?? "active", rack: device?.rack_id ?? placement?.rack_id ?? NONE, position: device?.position_u ?? placement?.position_u ?? null,
    face: device?.face ?? placement?.face ?? "front" as Face, asset: device?.asset_id ?? "", serial: show(device?.serial_number), tag: show(device?.asset_tag), notes: show(device?.notes),
  });
  const set = (patch: Partial<typeof form>) => setForm(current => ({ ...current, ...patch }));
  const { submit, saving, error } = useSubmit(RACK_WORKFLOWS.saveDevice, onSaved, device?.id);
  const [original] = useState(device);
  const templates = useMemo(() => new Map<string, Hardware>([
    ...data.hardware.map(item => [item.id, item] as const), ...GENERIC_HARDWARE.map((item, index) => [`generic:${index}`, item] as const),
  ]), [data.hardware]);
  const templateOptions = [...templates].map(([value, item]) => ({
    value, label: item.name, description: value.startsWith("generic:") ? "Generic" : [item.manufacturer, item.model].filter(Boolean).join(" ") || "Hardware library", keywords: [labelOf(DEVICE_ROLES, item.role)],
  }));
  const choose = (value: string) => {
    setSource(value);
    const item = templates.get(value);
    // A name the user already typed is theirs; the rest describes the hardware.
    if (item) setHardware(current => ({ ...hardwareForm(item), name: current.name || item.name }));
  };
  const linkAsset = async (value: string) => {
    const asset = value.replace(/^flexible-assets:/, "");
    set({ asset });
    if (!asset) return;
    const row = await tables.get("docs-assets", asset, organizationId).catch(() => null);
    const found = (row?.data ?? {}) as Record<string, unknown>;
    const traits = (found.traits && typeof found.traits === "object" ? found.traits : {}) as Record<string, unknown>;
    const from = (key: string) => typeof traits[key] === "string" && traits[key] !== "[REDACTED]" ? traits[key] as string : "";
    setForm(current => current.asset !== asset ? current : { ...current, serial: current.serial || from("serial_number"), tag: current.tag || from("asset_tag") });
    setHardware(current => ({ ...current, name: current.name || (typeof found.name === "string" ? found.name : ""), manufacturer: current.manufacturer || from("manufacturer_name"), model: current.model || from("model_name") }));
  };

  const rack = data.racks.find(item => item.id === form.rack);
  const height = Number(hardware.height);
  const others = data.devices.filter(item => item.rack_id === form.rack && item.id !== device?.id);
  const open = rack && Number.isInteger(height) && height > 0 ? openPositions(rack, { u_height: height, full_depth: hardware.fullDepth, face: form.face }, others) : [];
  // Equipment the user has not moved or resized stays where it is, even if others were rearranged meanwhile.
  const settled = original && original.rack_id === (rack?.id ?? null) && original.face === form.face && original.position_u === form.position
    && original.u_height === height && original.full_depth === hardware.fullDepth;
  // Changing height, depth or rack can close the chosen space; the nearest open one keeps the form valid.
  const position = settled ? original.position_u : open.length ? nearest(open, form.position ?? rack!.height_u) : null;
  const moved = position !== null && form.position !== null && position !== form.position;
  const full = Boolean(rack) && height > 0 && !settled && !open.length;
  return <FormDialog id="rack-device-form" title={device ? "Edit equipment" : "Add equipment"} saving={saving} error={error} submitLabel={device ? "Save equipment" : "Add equipment"}
    disabled={!hardware.name.trim() || full} onClose={onClose}
    onSubmit={() => submit(() => ({ organization_id: organizationId, ...(device ? { device_id: device.id } : {}), values: changes(original, {
      ...hardwareValues(hardware), status: form.status, rack_id: rack ? rack.id : null, position_u: rack && height > 0 ? position : null, face: form.face,
      asset_id: text(form.asset), serial_number: text(form.serial), asset_tag: text(form.tag), notes: text(form.notes),
    }) }))}>
    {!device && <BfCombobox label="Start from" placeholder="Choose hardware, or fill in the details" clearable options={templateOptions} value={source} onValueChange={choose} />}
    <HardwareFields form={hardware} set={patch => setHardware(current => ({ ...current, ...patch }))}>
      <BfSelect label="Rack" options={[{ value: NONE, label: "Not in a rack" }, ...data.racks.map(item => ({ value: item.id, label: item.name }))]} value={form.rack} onValueChange={value => set({ rack: value })} />
      <BfSelect label="Status" options={DEVICE_STATUSES} value={form.status} onValueChange={status => set({ status })} />
      {rack && <BfSelect label="Mounted from" options={[{ value: "front", label: "Front" }, { value: "rear", label: "Rear" }]} value={form.face} onValueChange={face => set({ face: face as Face })} />}
      {rack && height > 0 && <BfSelect label="Position" placeholder="No open space" disabled={!open.length} error={full ? `No open ${height}U space in this rack` : undefined} hint={moved ? "Moved to the nearest space that fits" : undefined}
        options={[...new Set(position === null ? open : [...open, position])].sort((a, b) => b - a).map(value => ({ value: String(value), label: positionLabel(rack, { position_u: value, u_height: height }) }))}
        value={position === null ? "" : String(position)} onValueChange={value => set({ position: Number(value) })} />}
      <BfTextField label="Serial number" value={form.serial} onChange={event => set({ serial: event.target.value })} />
      <BfTextField label="Asset tag" value={form.tag} onChange={event => set({ tag: event.target.value })} />
      <RelationshipField label="Documentation asset" value={form.asset ? `flexible-assets:${form.asset}` : ""} target="flexible-assets" organizationId={organizationId} onChange={value => { void linkAsset(value); }} />
      <BfTextarea label="Notes" value={form.notes} onChange={event => set({ notes: event.target.value })} />
    </HardwareFields>
  </FormDialog>;
}

export function CableDialog({ organizationId, device, port, cable, data, onClose, onSaved }: {
  organizationId: string; device: RackDevice; port: string; cable?: Cable; data: RackData; onClose: () => void; onSaved: (id: string) => void;
}) {
  const kindOf = (item: RackDevice | undefined, name: string) => item?.ports.find(entry => entry.name === name)?.kind;
  const near = kindOf(device, port) ?? "network";
  const existing = cable ? farEnd(cable, device.id, port) : null;
  const [form, setForm] = useState({
    device: existing?.deviceId ?? "", port: existing?.port ?? "", kind: cable?.kind ?? defaultCableKind(near), status: cable?.status ?? "connected",
    label: show(cable?.label), color: show(cable?.color), length: cable?.length_cm ? String(cable.length_cm / 100) : "", notes: show(cable?.notes),
  });
  const set = (patch: Partial<typeof form>) => setForm(current => ({ ...current, ...patch }));
  const { submit, saving, error } = useSubmit(RACK_WORKFLOWS.saveCable, onSaved, cable?.id);
  const [original] = useState(cable);
  // Edited from its B end, a cable keeps its orientation.
  const [nearSide, farSide] = cable && cable.b_device_id === device.id && cable.b_port === port ? ["b", "a"] : ["a", "b"];
  const inUse = useMemo(() => cablesByPort(data.cables), [data.cables]);
  const openPorts = (item: RackDevice) => item.ports.filter(entry => {
    const taken = inUse.get(portKey(item.id, entry.name));
    return !(item.id === device.id && entry.name === port) && portsConnect(near, entry.kind) && (!taken || taken.id === cable?.id);
  });
  const racks = new Map(data.racks.map(item => [item.id, item.name]));
  const devices = data.devices.filter(item => openPorts(item).length).map(item => ({ value: item.id, label: item.name, description: (item.rack_id && racks.get(item.rack_id)) || "Not in a rack" }));
  const far = data.devices.find(item => item.id === form.device);
  const power = near === "power-inlet" || near === "power-outlet";
  return <FormDialog id="rack-cable-form" title={cable ? "Edit cable" : "Connect port"} description={`${device.name}, ${port}`} saving={saving} error={error} submitLabel={cable ? "Save cable" : "Connect"}
    disabled={!form.device || !form.port} onClose={onClose}
    onSubmit={() => submit(() => ({ organization_id: organizationId, ...(cable ? { cable_id: cable.id } : {}), values: changes(original, {
      [`${nearSide}_device_id`]: device.id, [`${nearSide}_port`]: port, [`${farSide}_device_id`]: form.device, [`${farSide}_port`]: form.port, kind: form.kind, status: form.status, label: text(form.label), color: text(form.color),
      length_cm: form.length.trim() ? Math.round(Number(form.length) * 100) : null, notes: text(form.notes),
    }) }))}>
    <div className="editor-grid">
      <BfCombobox label="Connect to" placeholder="Choose equipment" emptyText="No equipment has an open matching port." options={devices} value={form.device} onValueChange={value => set({ device: value, port: "" })} />
      <BfSelect label="Port" searchable disabled={!far} placeholder="Choose a port" options={far ? openPorts(far).map(item => ({ value: item.name, label: item.name, description: labelOf(PORT_KINDS, item.kind) })) : []} value={form.port} onValueChange={value => set({ port: value })} />
      <BfSelect label="Cable" options={CABLE_KINDS.filter(item => power === (item.value === "power"))} value={form.kind} onValueChange={kind => set({ kind })} />
      <BfSelect label="Status" options={CABLE_STATUSES} value={form.status} onValueChange={status => set({ status })} />
      <BfTextField label="Label" value={form.label} onChange={event => set({ label: event.target.value })} />
      <BfSelect label="Color" options={[{ value: NONE, label: "Not recorded" }, ...CABLE_COLORS]} value={form.color || NONE} onValueChange={color => set({ color: color === NONE ? "" : color })} />
      <BfTextField label="Length in meters" type="number" min={0.01} step="0.01" value={form.length} onChange={event => set({ length: event.target.value })} />
      <BfTextarea label="Notes" value={form.notes} onChange={event => set({ notes: event.target.value })} />
    </div>
  </FormDialog>;
}

export function HardwareDialog({ item, copyOf, onClose, onSaved }: { item?: HardwareType; copyOf?: Hardware; onClose: () => void; onSaved: (id: string) => void }) {
  const [form, setForm] = useState(() => hardwareForm(item ?? (copyOf ? { ...copyOf, name: [copyOf.manufacturer, copyOf.model].filter(Boolean).join(" ") } : undefined)));
  const { submit, saving, error } = useSubmit(RACK_WORKFLOWS.saveType, onSaved, item?.id);
  const [original] = useState(item);
  return <FormDialog id="rack-hardware-form" title={item ? "Edit hardware" : "Add to hardware library"} description="Shared by every organization. Leave out customer names." saving={saving} error={error}
    submitLabel="Save hardware" disabled={!form.name.trim()} onClose={onClose} onSubmit={() => submit(() => ({ ...(item ? { device_type_id: item.id } : {}), values: changes(original, hardwareValues(form)) }))}>
    <HardwareFields form={form} set={patch => setForm(current => ({ ...current, ...patch }))} nameLabel="Hardware name" />
  </FormDialog>;
}

export function HardwareLibrary({ hardware, onClose, onChanged }: { hardware: HardwareType[]; onClose: () => void; onChanged: () => void }) {
  const [editing, setEditing] = useState<HardwareType | "new" | null>(null);
  const [removing, setRemoving] = useState<HardwareType | null>(null);
  return <BfDialog open drawer title="Hardware library" description="Makes and models you can reuse when adding equipment in any organization." onOpenChange={open => { if (!open) onClose(); }}>
    <div className="rack-sheet">
      <div><BfButton icon={<Plus size={15} />} onClick={() => setEditing("new")}>Add hardware</BfButton></div>
      {hardware.length ? <ul className="rack-library">{hardware.map(item => <li key={item.id}>
        <span><strong>{item.name}</strong><small>{[labelOf(DEVICE_ROLES, item.role), `${item.u_height}U`, `${item.ports.length} ports`].join(", ")}</small></span>
        <BfButton variant="ghost" aria-label={`Edit ${item.name}`} icon={<Pencil size={15} />} onClick={() => setEditing(item)} />
        <BfButton variant="ghost" aria-label={`Delete ${item.name}`} icon={<Trash2 size={15} />} onClick={() => setRemoving(item)} />
      </li>)}</ul> : <p className="muted">Nothing here yet. Generic hardware is always offered when you add equipment.</p>}
    </div>
    {editing && <HardwareDialog item={editing === "new" ? undefined : editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); onChanged(); }} />}
    {removing && <ConfirmDialog title={`Delete ${removing.name}?`} workflow={RACK_WORKFLOWS.deleteType} params={{ device_type_id: removing.id }} confirmLabel="Delete hardware" onClose={() => setRemoving(null)} onDone={() => { setRemoving(null); onChanged(); }}>
      Equipment already added from it is not changed.
    </ConfirmDialog>}
  </BfDialog>;
}

export function ConfirmDialog({ title, workflow, params, confirmLabel, onClose, onDone, children }: {
  title: string; workflow: string; params: Record<string, unknown>; confirmLabel: string; onClose: () => void; onDone: () => void; children: ReactNode;
}) {
  const { submit, saving, error } = useSubmit(workflow, onDone);
  return <BfDialog open title={title} onOpenChange={open => { if (!open && !saving) onClose(); }}
    footer={<><BfButton variant="secondary" disabled={saving} onClick={onClose}>Cancel</BfButton><BfButton variant="danger" disabled={saving} onClick={() => { void submit(() => params); }}>{saving ? "Working…" : confirmLabel}</BfButton></>}>
    {error && <BfAlert tone="danger" title="Could not finish">{error}</BfAlert>}
    <p>{children}</p>
  </BfDialog>;
}
