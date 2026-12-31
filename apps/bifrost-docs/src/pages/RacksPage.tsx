import { useEffect, useMemo, useState } from "react";
import { BookOpen, Loader2, Pencil, Plus, Trash2 } from "lucide-react";
import { Link, Navigate, useHref, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { BfAlert } from "@/components/bifrost/BfAlert";
import { BfButton } from "@/components/bifrost/BfButton";
import { BfChip } from "@/components/bifrost/BfChip";
import { BfDataTable, type BfDataColumn } from "@/components/bifrost/BfDataTable";
import { BfTextField } from "@/components/bifrost/BfField";
import { trackRecentRecord } from "@/components/layout/recentRecords";
import { useDocsOrganizations } from "@/components/layout/useDocsOrganizations";
import { DeviceDrawer } from "@/components/racks/DeviceDrawer";
import { RackElevation, RoleIcon, type RackDrag } from "@/components/racks/RackElevation";
import { ConfirmDialog, DeviceDialog, HardwareLibrary, RackDialog, errorText, type DevicePlacement } from "@/components/racks/RackForms";
import { RecordCrumbs } from "@/components/records/RecordSheet";
import { useWorkflowMutation } from "@/lib/data";
import { canSeeType, useMyAccess } from "@/lib/docs-settings";
import { RACK_STATUSES, RACK_WORKFLOWS, labelOf, positionLabel, rackUsage, statusTone, type Face, type Rack, type RackDevice } from "@/lib/racks";
import { useRackData } from "@/lib/useRackData";
import "./HomePages.css";

const racksPath = (organizationId: string) => `/org/${encodeURIComponent(organizationId)}/racks`;
const plural = (count: number, noun: string) => `${count.toLocaleString()} ${noun}${count === 1 ? "" : "s"}`;

function Bar({ value, of }: { value: number; of: number }) {
  return <span className="rack-bar" data-over={value > of || undefined} aria-hidden="true"><i style={{ width: `${Math.min(100, of ? value / of * 100 : 0)}%` }} /></span>;
}

function Tray({ devices, onSelect, onDrag }: { devices: RackDevice[]; onSelect: (device: RackDevice) => void; onDrag?: (drag: RackDrag | null) => void }) {
  return <ul className="rack-tray">{devices.map(device => <li key={device.id}>
    <button type="button" className="rack-tray__item" data-role={device.role} draggable={Boolean(onDrag) && device.u_height > 0} onClick={() => onSelect(device)}
      onDragStart={event => { event.dataTransfer.effectAllowed = "move"; event.dataTransfer.setData("text/plain", device.name); onDrag?.({ device, grab: device.u_height - 1 }); }} onDragEnd={() => onDrag?.(null)}>
      <RoleIcon role={device.role} /><span>{device.name}</span><small>{device.u_height}U</small>
    </button></li>)}</ul>;
}

/** The racks of one organization or, without one, of every organization the viewer can see. */
export function RacksPage({ canWrite }: { canWrite: boolean }) {
  const { orgId = "" } = useParams();
  const { organizations, isProvider, selected } = useDocsOrganizations();
  const access = useMyAccess(orgId);
  const baseHref = useHref("/").replace(/\/$/, "");
  const data = useRackData(orgId);
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [dialog, setDialog] = useState<"rack" | "device" | "library" | null>(null);
  const names = useMemo(() => new Map(organizations.map(item => [item.id, item.name])), [organizations]);
  const locations = useMemo(() => new Map(data.locations.map(item => [item.id, item.name])), [data.locations]);
  const usage = useMemo(() => {
    const byRack = new Map<string, RackDevice[]>();
    for (const device of data.devices) if (device.rack_id) byRack.set(device.rack_id, [...byRack.get(device.rack_id) ?? [], device]);
    return new Map(data.racks.map(rack => [rack.id, { ...rackUsage(rack, byRack.get(rack.id) ?? []), devices: byRack.get(rack.id)?.length ?? 0 }]));
  }, [data.racks, data.devices]);
  const search = params.get("q") ?? "";
  const term = search.trim().toLowerCase();
  const rows = data.racks.filter(rack => !term || [rack.name, rack.room, rack.serial_number, rack.asset_tag, locations.get(rack.location_id ?? ""), orgId ? "" : names.get(rack.organization_id)].some(value => value?.toLowerCase().includes(term)));
  const loose = orgId ? data.devices.filter(device => !device.rack_id) : [];
  const device = orgId ? data.devices.find(item => item.id === params.get("device")) : undefined;
  const openDevice = (id: string | null) => { const next = new URLSearchParams(params); if (id) next.set("device", id); else next.delete("device"); setParams(next, { replace: true }); };
  const reload = () => { void data.reload(); };
  if (orgId && access.loaded && !canSeeType(access, "racks")) return <div className="docs-page"><BfAlert tone="warning" title="Racks are not available">Your access does not include racks for this organization.</BfAlert></div>;

  const columns: BfDataColumn<Rack>[] = [
    ...(orgId ? [] : [{ id: "organization", header: "Organization", accessor: (rack: Rack) => names.get(rack.organization_id) ?? "Unavailable organization", width: "18%" }]),
    { id: "name", header: "Rack", accessor: "name", width: "18%" },
    { id: "location", header: "Location", accessor: rack => rack.location_id ? locations.get(rack.location_id) ?? "Unavailable location" : "—", width: "18%" },
    { id: "room", header: "Room or row", accessor: rack => rack.room ?? "—", width: "14%" },
    { id: "space", header: "Space used", width: "18%", sortValue: rack => (usage.get(rack.id)?.used ?? 0) / rack.height_u, cell: rack => <span className="rack-usage"><Bar value={usage.get(rack.id)?.used ?? 0} of={rack.height_u} />{usage.get(rack.id)?.used ?? 0} of {rack.height_u}U</span> },
    { id: "devices", header: "Equipment", align: "end", accessor: rack => usage.get(rack.id)?.devices ?? 0, sortValue: rack => usage.get(rack.id)?.devices ?? 0, width: "10%" },
    { id: "status", header: "Status", sortValue: rack => rack.status, cell: rack => <BfChip tone={statusTone(rack.status)}>{labelOf(RACK_STATUSES, rack.status)}</BfChip>, width: "12%" },
  ];
  return <div className="docs-page">
    <section className="page-heading"><div><p className="section-kicker">{orgId ? selected?.name ?? "Organization" : "All organizations"}</p><h1>Racks</h1></div>
      {canWrite && orgId && <div className="page-heading__actions">
        {isProvider && <BfButton variant="ghost" icon={<BookOpen size={15} />} onClick={() => setDialog("library")}>Hardware library</BfButton>}
        <BfButton variant="secondary" icon={<Plus size={15} />} onClick={() => setDialog("device")}>Add equipment</BfButton>
        <BfButton icon={<Plus size={15} />} onClick={() => setDialog("rack")}>New rack</BfButton>
      </div>}
    </section>
    {data.error && <BfAlert tone="danger" title="Racks could not load" action={<BfButton variant="secondary" onClick={reload}>Retry</BfButton>}>{data.error}</BfAlert>}
    {(!data.error || data.racks.length > 0) && <BfDataTable rows={rows} columns={columns} getRowId={rack => rack.id} ariaLabel="Racks" loading={data.loading} defaultSort={{ columnId: "name", direction: "ascending" }} minWidth="860px"
      toolbar={<BfTextField label="Find a rack" type="search" value={search} onChange={event => { const next = new URLSearchParams(params); if (event.target.value) next.set("q", event.target.value); else next.delete("q"); setParams(next, { replace: true }); }} />}
      getRowHref={rack => `${baseHref}${racksPath(rack.organization_id)}/${encodeURIComponent(rack.id)}`} onRowActivate={rack => navigate(`${racksPath(rack.organization_id)}/${encodeURIComponent(rack.id)}`)}
      emptyState={term ? { title: "No matching racks" } : { title: "No racks yet", description: canWrite && orgId ? "Create a rack, then place its equipment." : undefined, action: canWrite && orgId ? <BfButton onClick={() => setDialog("rack")}>New rack</BfButton> : undefined }} />}
    {loose.length > 0 && <section aria-labelledby="loose-equipment"><h2 id="loose-equipment" className="home-section-title">Equipment not in a rack</h2><Tray devices={loose} onSelect={item => openDevice(item.id)} /></section>}
    {dialog === "rack" && <RackDialog organizationId={orgId} locations={data.locations} onClose={() => setDialog(null)} onSaved={id => navigate(`${racksPath(orgId)}/${encodeURIComponent(id)}`)} />}
    {dialog === "device" && <DeviceDialog organizationId={orgId} data={data} onClose={() => setDialog(null)} onSaved={() => { setDialog(null); reload(); }} />}
    {dialog === "library" && <HardwareLibrary hardware={data.hardware} onClose={() => setDialog(null)} onChanged={reload} />}
    {device && <DeviceDrawer key={device.id} device={device} data={data} canEdit={canWrite} canEditLibrary={canWrite && isProvider} onOpenDevice={openDevice} onChanged={reload} onClose={() => openDevice(null)} />}
  </div>;
}

export function RackPage({ canWrite }: { canWrite: boolean }) {
  const { orgId = "", id = "" } = useParams();
  const { isProvider, viewerId } = useDocsOrganizations();
  const data = useRackData(orgId);
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [drag, setDrag] = useState<RackDrag | null>(null);
  const [adding, setAdding] = useState<DevicePlacement | null>(null);
  const [dialog, setDialog] = useState<"edit" | "delete" | null>(null);
  const [moving, setMoving] = useState("");
  const [moveError, setMoveError] = useState("");
  const save = useWorkflowMutation<{ id: string }>(RACK_WORKFLOWS.saveDevice);
  const rack = data.racks.find(item => item.id === id);
  useEffect(() => { if (rack) trackRecentRecord(viewerId, { id: rack.id, kind: "racks", name: rack.name, organizationId: orgId }); }, [viewerId, rack?.id, rack?.name, orgId]);
  const reload = () => { void data.reload(); };
  if (data.loading) return <div className="route-state"><Loader2 className="spin" />Loading rack…</div>;
  if (!rack) return <div className="docs-page"><RecordCrumbs items={[{ label: "Racks", to: racksPath(orgId) }, { label: "Rack" }]} />
    <BfAlert tone={data.error ? "danger" : "warning"} title={data.error ? "Rack could not load" : "Rack not found"} action={data.error ? <BfButton variant="secondary" onClick={reload}>Retry</BfButton> : undefined}>{data.error || "It was deleted, or your access does not include it."}</BfAlert></div>;

  const mounted = data.devices.filter(device => device.rack_id === rack.id);
  const side = mounted.filter(device => !device.u_height);
  const loose = data.devices.filter(device => !device.rack_id);
  const usage = rackUsage(rack, mounted);
  const location = data.locations.find(item => item.id === rack.location_id);
  const device = data.devices.find(item => item.id === params.get("device"));
  const openDevice = (next: string | null) => setParams(next ? { device: next } : {}, { replace: true });
  const move = async (item: RackDevice, position_u: number, face: Face) => {
    if (moving || (item.rack_id === rack.id && item.position_u === position_u && item.face === face)) return;
    setMoving(item.name); setMoveError("");
    try { await save.mutate({ organization_id: orgId, device_id: item.id, values: { rack_id: rack.id, position_u, face } }); await data.reload(); }
    catch (failure) { setMoveError(`${item.name}: ${errorText(failure)}`); reload(); }
    finally { setMoving(""); }
  };
  const elevation = (face: Face) => <RackElevation rack={rack} devices={mounted} face={face} selectedId={device?.id} drag={drag} onDrag={setDrag} onSelect={item => openDevice(item.id)}
    onAdd={canWrite ? (position_u, side) => setAdding({ rack_id: rack.id, position_u, face: side }) : undefined} onMove={canWrite && !moving ? (item, unit, side) => { void move(item, unit, side); } : undefined} />;
  return <div className="docs-page">
    <RecordCrumbs items={[{ label: "Racks", to: racksPath(orgId) }, { label: rack.name }]} />
    <section className="page-heading"><div>
      <div className="rack-title"><h1>{rack.name}</h1><BfChip tone={statusTone(rack.status)}>{labelOf(RACK_STATUSES, rack.status)}</BfChip></div>
      <p>{location ? <Link className="rack-link" to={`/org/${encodeURIComponent(orgId)}/locations/${encodeURIComponent(location.id)}`}>{location.name}</Link> : rack.location_id ? "Unavailable location" : "No location"}{rack.room && `, ${rack.room}`}</p>
    </div>
      {canWrite && <div className="page-heading__actions">
        <BfButton variant="secondary" icon={<Trash2 size={15} />} onClick={() => setDialog("delete")}>Delete</BfButton>
        <BfButton variant="secondary" icon={<Pencil size={15} />} onClick={() => setDialog("edit")}>Edit rack</BfButton>
        <BfButton icon={<Plus size={15} />} onClick={() => setAdding({ rack_id: rack.id, position_u: null, face: "front" })}>Add equipment</BfButton>
      </div>}
    </section>
    {data.error && <BfAlert tone="warning" title="Showing the last loaded version" action={<BfButton variant="secondary" onClick={reload}>Retry</BfButton>}>{data.error}</BfAlert>}
    {moveError && <BfAlert tone="danger" title="Equipment was not moved">{moveError}</BfAlert>}
    <div className="rack-meters">
      <div className="rack-meter"><span>Space used</span><strong>{usage.used} of {rack.height_u}U</strong><Bar value={usage.used} of={rack.height_u} /></div>
      <div className="rack-meter"><span>Power draw</span><strong>{usage.watts.toLocaleString()}{rack.power_capacity_w ? ` of ${rack.power_capacity_w.toLocaleString()}` : ""} W</strong>
        {rack.power_capacity_w ? <Bar value={usage.watts} of={rack.power_capacity_w} /> : null}{usage.unknownWatts > 0 && <small>{plural(usage.unknownWatts, "device")} without a power figure</small>}</div>
      <div className="rack-meter"><span>Equipment</span><strong>{mounted.length}</strong></div>
    </div>
    <p className="sr-only" role="status">{moving ? `Moving ${moving}` : ""}</p>
    <div className="rack-layout">
      <div className="rack-faces" aria-busy={Boolean(moving)}>{elevation("front")}{elevation("rear")}</div>
      <aside className="rack-side" aria-label="Rack equipment">
        {side.length > 0 && <section><h2>Side mounted (0U)</h2><Tray devices={side} onSelect={item => openDevice(item.id)} /></section>}
        <section><h2>Not in a rack</h2>{loose.length ? <Tray devices={loose} onSelect={item => openDevice(item.id)} onDrag={canWrite ? setDrag : undefined} />
          : <p>All of this organization's equipment is in a rack.</p>}</section>
        {(rack.serial_number || rack.asset_tag || rack.notes) && <section><h2>Rack details</h2>
          {rack.serial_number && <p>Serial number: {rack.serial_number}</p>}{rack.asset_tag && <p>Asset tag: {rack.asset_tag}</p>}{rack.notes && <p className="rack-notes">{rack.notes}</p>}</section>}
      </aside>
    </div>
    {adding && <DeviceDialog organizationId={orgId} placement={adding} data={data} onClose={() => setAdding(null)} onSaved={() => { setAdding(null); reload(); }} />}
    {dialog === "edit" && <RackDialog organizationId={orgId} rack={rack} locations={data.locations} onClose={() => setDialog(null)} onSaved={() => { setDialog(null); reload(); }} />}
    {dialog === "delete" && <ConfirmDialog title={`Delete ${rack.name}?`} workflow={RACK_WORKFLOWS.deleteRack} params={{ organization_id: orgId, rack_id: rack.id, unrack_devices: mounted.length > 0 }} confirmLabel="Delete rack" onClose={() => setDialog(null)} onDone={() => navigate(racksPath(orgId))}>
      This cannot be undone.{mounted.length ? ` ${plural(mounted.length, "device")} will be kept as equipment not in a rack, with ${mounted.length === 1 ? "its" : "their"} cables.` : ""}
    </ConfirmDialog>}
    {device && <DeviceDrawer key={device.id} device={device} data={data} canEdit={canWrite} canEditLibrary={canWrite && isProvider} onOpenDevice={openDevice} onChanged={reload} onClose={() => openDevice(null)} />}
  </div>;
}

/** Search results name a device; its page is the rack that holds it. */
export function RackDeviceRedirect() {
  const { orgId = "", id = "" } = useParams();
  const data = useRackData(orgId);
  if (data.loading) return <div className="route-state"><Loader2 className="spin" />Loading equipment…</div>;
  const device = data.devices.find(item => item.id === id);
  if (!device) return <div className="docs-page"><BfAlert tone="warning" title="Equipment not found">{data.error || "It was deleted, or your access does not include it."}</BfAlert></div>;
  return <Navigate replace to={`${racksPath(orgId)}${device.rack_id ? `/${encodeURIComponent(device.rack_id)}` : ""}?device=${encodeURIComponent(id)}`} />;
}
