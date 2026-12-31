import { useRef, useState, type CSSProperties, type DragEvent } from "react";
import { BatteryCharging, Box, Cable, EthernetPort, HardDrive, LayoutPanelTop, Monitor, Network, Plug, Plus, Router, Server, Shield, SquareDashed, Wifi, type LucideIcon } from "lucide-react";
import { DEVICE_ROLES, fits, labelOf, positionLabel, unitLabel, type Face, type Rack, type RackDevice } from "@/lib/racks";
import "./racks.css";

const ICONS: Record<string, LucideIcon> = {
  server: Server, storage: HardDrive, switch: Network, router: Router, firewall: Shield, wireless: Wifi, "patch-panel": EthernetPort,
  kvm: Monitor, ups: BatteryCharging, pdu: Plug, shelf: LayoutPanelTop, "cable-management": Cable, blank: SquareDashed, reserved: SquareDashed,
};
export function RoleIcon({ role, size = 14 }: { role: string; size?: number }) {
  const Icon = ICONS[role] ?? Box;
  return <Icon size={size} aria-hidden="true" />;
}

/** The device being dragged, and which of its units (from the bottom) the pointer holds. */
export type RackDrag = { device: RackDevice; grab: number };

export function RackElevation({ rack, devices, face, selectedId, drag, onDrag, onSelect, onAdd, onMove }: {
  rack: Rack; devices: RackDevice[]; face: Face; selectedId?: string;
  drag: RackDrag | null; onDrag: (drag: RackDrag | null) => void;
  onSelect: (device: RackDevice) => void;
  /** Omitted for viewers who cannot edit. */
  onAdd?: (unit: number, face: Face) => void;
  onMove?: (device: RackDevice, unit: number, face: Face) => void;
}) {
  const grid = useRef<HTMLDivElement>(null);
  const [target, setTarget] = useState<number | null>(null);
  const rows = (unit: number, height: number): CSSProperties => ({ gridRow: `${rack.height_u - unit - height + 2} / span ${height}` });
  const units = Array.from({ length: rack.height_u }, (_, index) => rack.height_u - index);
  const visible = devices.filter(device => device.position_u !== null && device.u_height > 0 && (device.face === face || device.full_depth));
  const occupied = new Set(visible.flatMap(device => Array.from({ length: device.u_height }, (_, index) => device.position_u! + index)));
  const title = face === "front" ? "Front" : "Rear";

  const unitAt = (event: DragEvent) => {
    const box = grid.current!.getBoundingClientRect();
    const row = Math.floor((event.clientY - box.top) / (box.height / rack.height_u));
    const height = drag!.device.u_height;
    return Math.max(1, Math.min(rack.height_u - height + 1, rack.height_u - row - drag!.grab));
  };
  const placed = drag && target !== null ? { ...drag.device, position_u: target, face } : null;
  const valid = placed ? fits(rack, placed, devices.filter(device => device.id !== placed.id)) : false;
  const droppable = Boolean(drag && onMove && drag.device.u_height > 0);

  return <section className="rack-face" aria-label={`${title} of ${rack.name}`}>
    <h3>{title}</h3>
    <div className="rack-frame">
      <div className="rack-units" style={{ "--rack-units": rack.height_u } as CSSProperties} aria-hidden="true">{units.map(unit => <span key={unit}>{unitLabel(rack, unit)}</span>)}</div>
      <div ref={grid} className="rack-grid" style={{ "--rack-units": rack.height_u } as CSSProperties}
        onDragOver={event => { if (!droppable) return; event.preventDefault(); event.dataTransfer.dropEffect = "move"; setTarget(unitAt(event)); }}
        onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setTarget(null); }}
        onDrop={event => {
          if (!droppable) return;
          event.preventDefault();
          const unit = unitAt(event), device = drag!.device;
          setTarget(null); onDrag(null);
          if (fits(rack, { ...device, position_u: unit, face }, devices.filter(item => item.id !== device.id))) onMove!(device, unit, face);
        }}>
        {units.map(unit => occupied.has(unit) ? null : onAdd
          // Keyboard users add equipment from the page's button, which offers every open position.
          ? <button key={unit} type="button" tabIndex={-1} className="rack-slot" style={rows(unit, 1)} aria-label={`Add equipment at U${unitLabel(rack, unit)}, ${face}`} onClick={() => onAdd(unit, face)}><Plus size={12} aria-hidden="true" /></button>
          : <span key={unit} className="rack-slot" style={rows(unit, 1)} />)}
        {[...visible].sort((a, b) => b.position_u! - a.position_u!).map(device => {
          const behind = device.face !== face;
          const position = positionLabel(rack, device);
          return <button key={device.id} type="button" className="rack-device" data-role={device.role} data-status={device.status} data-behind={behind || undefined}
            data-dragging={drag?.device.id === device.id || undefined} aria-pressed={selectedId === device.id} style={rows(device.position_u!, device.u_height)}
            aria-label={`${device.name}, ${labelOf(DEVICE_ROLES, device.role)}, ${position}${behind ? `, mounted from the ${device.face}` : ""}`} title={`${device.name} · ${position}`}
            draggable={Boolean(onMove)} onClick={() => onSelect(device)}
            onDragStart={event => {
              const box = event.currentTarget.getBoundingClientRect();
              const fromTop = Math.floor((event.clientY - box.top) / (box.height / device.u_height));
              event.dataTransfer.effectAllowed = "move";
              event.dataTransfer.setData("text/plain", device.name);
              onDrag({ device, grab: Math.max(0, Math.min(device.u_height - 1, device.u_height - 1 - fromTop)) });
            }}
            onDragEnd={() => { setTarget(null); onDrag(null); }}>
            <RoleIcon role={device.role} /><span>{device.name}</span>{behind ? <small>{device.face}</small> : device.u_height > 1 && <small>{device.u_height}U</small>}
          </button>;
        })}
        {placed && droppable && <div className="rack-drop" data-valid={valid} style={rows(placed.position_u!, placed.u_height)}>{valid ? positionLabel(rack, placed) : "Does not fit"}</div>}
      </div>
    </div>
  </section>;
}
