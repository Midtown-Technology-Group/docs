import { useMemo, useState } from "react";
import { BookPlus, Cable as CableIcon, Pencil, Trash2, Undo2 } from "lucide-react";
import { Link } from "react-router-dom";
import { BfAlert } from "@/components/bifrost/BfAlert";
import { BfActionMenu } from "@/components/bifrost/BfActionMenu";
import { BfButton } from "@/components/bifrost/BfButton";
import { BfChip } from "@/components/bifrost/BfChip";
import { BfDataTable, type BfDataColumn } from "@/components/bifrost/BfDataTable";
import { BfDialog } from "@/components/bifrost/BfDialog";
import { RecordChip } from "@/components/RecordChip";
import { PropertySection } from "@/components/records/RecordSheet";
import { useWorkflowMutation } from "@/lib/data";
import { CABLE_KINDS, CABLE_STATUSES, DEVICE_ROLES, DEVICE_STATUSES, PORT_KINDS, RACK_WORKFLOWS, cablesByPort, farEnd, labelOf, portKey, positionLabel, statusTone, type Cable, type Port, type RackDevice } from "@/lib/racks";
import type { RackData } from "@/lib/useRackData";
import { CableDialog, ConfirmDialog, DeviceDialog, HardwareDialog, errorText } from "./RackForms";

export function DeviceDrawer({ device, data, canEdit, canEditLibrary, onOpenDevice, onChanged, onClose }: {
  device: RackDevice; data: RackData; canEdit: boolean; canEditLibrary: boolean;
  onOpenDevice: (id: string) => void; onChanged: () => void; onClose: () => void;
}) {
  const [action, setAction] = useState<"edit" | "delete" | "library" | null>(null);
  const [cabling, setCabling] = useState<{ port: string; cable?: Cable } | null>(null);
  const [unplugging, setUnplugging] = useState<{ port: string; cable: Cable } | null>(null);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const save = useWorkflowMutation<{ id: string }>(RACK_WORKFLOWS.saveDevice);
  const rack = data.racks.find(item => item.id === device.rack_id);
  const byPort = useMemo(() => cablesByPort(data.cables), [data.cables]);
  const devices = useMemo(() => new Map(data.devices.map(item => [item.id, item])), [data.devices]);
  const connected = device.ports.filter(port => byPort.has(portKey(device.id, port.name))).length;
  const base = `/org/${encodeURIComponent(device.organization_id)}/racks`;
  const done = () => { setAction(null); setCabling(null); setUnplugging(null); onChanged(); };
  const unrack = async () => {
    setWorking(true); setError("");
    try { await save.mutate({ organization_id: device.organization_id, device_id: device.id, values: { rack_id: null } }); onChanged(); }
    catch (failure) { setError(errorText(failure)); }
    finally { setWorking(false); }
  };
  const columns: BfDataColumn<Port>[] = [
    { id: "port", header: "Port", accessor: "name", width: "24%" },
    { id: "kind", header: "Kind", accessor: port => labelOf(PORT_KINDS, port.kind), width: "20%" },
    { id: "far", header: "Connected to", width: canEdit ? "36%" : "56%", clampLines: 0, cell: port => {
      const cable = byPort.get(portKey(device.id, port.name));
      if (!cable) return <span className="muted">Open</span>;
      const end = farEnd(cable, device.id, port.name);
      const far = devices.get(end.deviceId);
      return <span title={[labelOf(CABLE_KINDS, cable.kind), cable.label, cable.color, cable.length_cm && `${cable.length_cm / 100} m`].filter(Boolean).join(", ")}>
        {cable.color && <i className="rack-cable-color" style={{ background: cable.color }} aria-hidden="true" />}
        {far ? <button type="button" className="rack-link" onClick={() => onOpenDevice(far.id)}>{far.name}, {end.port}</button> : `Unavailable equipment, ${end.port}`}
        {cable.status !== "connected" && <small className="muted"> ({labelOf(CABLE_STATUSES, cable.status).toLowerCase()})</small>}{cable.label && <small className="muted rack-cable-label">{cable.label}</small>}
      </span>;
    } },
    ...(canEdit ? [{ id: "actions", header: <span className="sr-only">Actions</span>, align: "end" as const, width: "20%", cell: (port: Port) => {
      const cable = byPort.get(portKey(device.id, port.name));
      return cable ? <BfActionMenu label={`Cable on ${port.name}`} items={[{ value: "edit", label: "Edit cable" }, { value: "disconnect", label: "Disconnect", tone: "danger" }]}
        onSelect={value => value === "edit" ? setCabling({ port: port.name, cable }) : setUnplugging({ port: port.name, cable })} />
        : <button type="button" className="rack-link" aria-label={`Connect ${port.name}`} onClick={() => setCabling({ port: port.name })}>Connect</button>;
    } }] : []),
  ];
  return <BfDialog open drawer title={device.name} description={labelOf(DEVICE_ROLES, device.role)} onOpenChange={open => { if (!open) onClose(); }}>
    <div className="rack-sheet">
      {error && <BfAlert tone="danger" title="Could not remove from rack">{error}</BfAlert>}
      {canEdit && <div className="rack-sheet__actions">
        <BfButton variant="secondary" icon={<Pencil size={15} />} onClick={() => setAction("edit")}>Edit or move</BfButton>
        {device.rack_id && <BfButton variant="secondary" icon={<Undo2 size={15} />} disabled={working} onClick={() => { void unrack(); }}>Remove from rack</BfButton>}
        {canEditLibrary && <BfButton variant="secondary" icon={<BookPlus size={15} />} onClick={() => setAction("library")}>Add to library</BfButton>}
        <BfButton variant="secondary" icon={<Trash2 size={15} />} onClick={() => setAction("delete")}>Delete</BfButton>
      </div>}
      <PropertySection title="Details" rows={[
        { label: "Status", value: <BfChip tone={statusTone(device.status)}>{labelOf(DEVICE_STATUSES, device.status)}</BfChip> },
        { label: "Rack", value: rack ? <Link className="rack-link" to={`${base}/${encodeURIComponent(rack.id)}?device=${encodeURIComponent(device.id)}`}>{rack.name}</Link> : "Not in a rack" },
        { label: "Position", value: rack ? device.u_height ? `${positionLabel(rack, device)}, ${device.face}` : `Side mounted, ${device.face}` : null },
        { label: "Size", value: `${device.u_height}U, ${device.full_depth ? "full depth" : "half depth"}` },
        { label: "Documentation asset", value: device.asset_id ? <RecordChip value={`flexible-assets:${device.asset_id}`} target="flexible-assets" organizationId={device.organization_id} /> : null },
        { label: "Manufacturer", value: device.manufacturer }, { label: "Model", value: device.model },
        { label: "Serial number", value: device.serial_number, copy: true, mono: true }, { label: "Asset tag", value: device.asset_tag, copy: true, mono: true },
        { label: "Power draw", value: device.power_draw_w === null ? null : `${device.power_draw_w.toLocaleString()} W` },
        { label: "Notes", value: device.notes ? <p className="rack-notes">{device.notes}</p> : null, wide: true },
      ]} />
      <PropertySection title={`Ports${device.ports.length ? ` (${connected} of ${device.ports.length} connected)` : ""}`} icon={CableIcon}>
        {device.ports.length ? <BfDataTable rows={device.ports} columns={columns} getRowId={port => port.name} ariaLabel={`Ports on ${device.name}`} minWidth="0px" /> : <p className="record-section__empty">{canEdit ? "No ports recorded. Edit this equipment to add them." : "No ports recorded."}</p>}
      </PropertySection>
    </div>
    {action === "edit" && <DeviceDialog organizationId={device.organization_id} device={device} data={data} onClose={() => setAction(null)} onSaved={done} />}
    {action === "library" && <HardwareDialog copyOf={device} onClose={() => setAction(null)} onSaved={done} />}
    {action === "delete" && <ConfirmDialog title={`Delete ${device.name}?`} workflow={RACK_WORKFLOWS.deleteDevice} params={{ organization_id: device.organization_id, device_id: device.id }} confirmLabel="Delete equipment" onClose={() => setAction(null)} onDone={() => { onClose(); onChanged(); }}>
      This cannot be undone.{connected ? ` ${connected} connected cable${connected === 1 ? " is" : "s are"} deleted too.` : ""}{device.asset_id ? " The linked documentation asset is kept." : ""}
    </ConfirmDialog>}
    {cabling && <CableDialog organizationId={device.organization_id} device={device} {...cabling} data={data} onClose={() => setCabling(null)} onSaved={done} />}
    {unplugging && <ConfirmDialog title={`Disconnect ${unplugging.port}?`} workflow={RACK_WORKFLOWS.deleteCable} params={{ organization_id: device.organization_id, cable_id: unplugging.cable.id }} confirmLabel="Disconnect" onClose={() => setUnplugging(null)} onDone={done}>
      The cable record is deleted from both ends.
    </ConfirmDialog>}
  </BfDialog>;
}
