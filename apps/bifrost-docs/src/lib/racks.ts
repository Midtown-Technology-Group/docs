/** Rack geometry, port patterns and labels. The rack workflows enforce the same rules on every write. */

export type PortKind = "network" | "fiber" | "console" | "power-inlet" | "power-outlet";
export type Port = { name: string; kind: PortKind };
export type Face = "front" | "rear";
export type Hardware = {
  name: string; role: string; manufacturer: string | null; model: string | null;
  u_height: number; full_depth: boolean; power_draw_w: number | null; ports: Port[];
};
export type HardwareType = Hardware & { id: string };
export type Rack = {
  id: string; organization_id: string; name: string; status: string; height_u: number; top_down: boolean;
  location_id: string | null; room: string | null; serial_number: string | null; asset_tag: string | null;
  power_capacity_w: number | null; notes: string | null;
};
export type RackDevice = Hardware & {
  id: string; organization_id: string; status: string; rack_id: string | null; position_u: number | null; face: Face;
  asset_id: string | null; serial_number: string | null; asset_tag: string | null; notes: string | null;
};
export type Cable = {
  id: string; organization_id: string; a_device_id: string; a_port: string; b_device_id: string; b_port: string;
  kind: string; status: string; label: string | null; color: string | null; length_cm: number | null; notes: string | null;
};

const option = (value: string, label: string) => ({ value, label });
export const RACK_STATUSES = [option("active", "Active"), option("planned", "Planned"), option("reserved", "Reserved"), option("decommissioned", "Decommissioned")];
export const DEVICE_STATUSES = [option("active", "Active"), option("planned", "Planned"), option("staged", "Staged"), option("offline", "Offline"), option("decommissioning", "Decommissioning")];
export const DEVICE_ROLES = [
  option("server", "Server"), option("storage", "Storage"), option("switch", "Switch"), option("router", "Router"), option("firewall", "Firewall"),
  option("wireless", "Wireless"), option("patch-panel", "Patch panel"), option("kvm", "KVM or console"), option("ups", "UPS"), option("pdu", "PDU"),
  option("shelf", "Shelf"), option("cable-management", "Cable management"), option("blank", "Blank panel"), option("reserved", "Reserved space"), option("other", "Other"),
];
export const PORT_KINDS = [option("network", "Network"), option("fiber", "Fiber"), option("console", "Console"), option("power-inlet", "Power in"), option("power-outlet", "Power outlet")];
export const CABLE_KINDS = [option("copper", "Copper"), option("fiber", "Fiber"), option("dac", "DAC"), option("console", "Console"), option("power", "Power"), option("other", "Other")];
export const CABLE_STATUSES = [option("connected", "Connected"), option("planned", "Planned"), option("decommissioning", "Decommissioning")];
export const CABLE_COLORS = ["black", "white", "gray", "blue", "green", "yellow", "orange", "red", "purple", "pink", "aqua"].map(color => option(color, color[0].toUpperCase() + color.slice(1)));
export const labelOf = (options: Array<{ value: string; label: string }>, value: string | null | undefined) => options.find(item => item.value === value)?.label ?? value ?? "";
export const statusTone = (status: string) => status === "active" || status === "connected" ? "success" as const : status === "offline" ? "danger" as const : status.startsWith("decommission") ? "warning" as const : "neutral" as const;

type Placed = Pick<RackDevice, "position_u" | "u_height" | "face" | "full_depth">;

/** Units a device occupies, lowest first. Empty when it is unracked or zero-U. */
export function unitsOf(device: Pick<Placed, "position_u" | "u_height">): number[] {
  return device.position_u === null ? [] : Array.from({ length: device.u_height }, (_, index) => device.position_u! + index);
}

export function overlaps(left: Placed, right: Placed): boolean {
  if (left.position_u === null || right.position_u === null || !left.u_height || !right.u_height) return false;
  if (left.position_u >= right.position_u + right.u_height || right.position_u >= left.position_u + left.u_height) return false;
  return left.full_depth || right.full_depth || left.face === right.face;
}

export function fits(rack: Pick<Rack, "height_u">, device: Placed, others: Placed[]): boolean {
  if (device.position_u === null || device.position_u < 1 || device.position_u + device.u_height - 1 > rack.height_u) return false;
  return !others.some(other => overlaps(device, other));
}

/** Every lowest unit where the device fits, from the bottom up. */
export function openPositions(rack: Pick<Rack, "height_u">, device: Omit<Placed, "position_u">, others: Placed[]): number[] {
  return Array.from({ length: rack.height_u }, (_, index) => index + 1).filter(position_u => fits(rack, { ...device, position_u }, others));
}

export const unitLabel = (rack: Pick<Rack, "height_u" | "top_down">, unit: number) => rack.top_down ? rack.height_u - unit + 1 : unit;

export function positionLabel(rack: Pick<Rack, "height_u" | "top_down">, device: Pick<Placed, "position_u" | "u_height">): string {
  const labels = unitsOf(device).map(unit => unitLabel(rack, unit)).sort((a, b) => a - b);
  if (!labels.length) return "0U";
  return labels.length === 1 ? `U${labels[0]}` : `U${labels[0]}–${labels[labels.length - 1]}`;
}

/** Power sources pass power on; counting their rating as load would double it. */
const POWER_SOURCES = new Set(["ups", "pdu"]);

export function rackUsage(rack: Pick<Rack, "height_u">, devices: RackDevice[]) {
  const used = new Set(devices.flatMap(unitsOf).filter(unit => unit <= rack.height_u)).size;
  const loads = devices.filter(device => !POWER_SOURCES.has(device.role));
  return {
    used, free: rack.height_u - used,
    watts: loads.reduce((sum, device) => sum + (device.power_draw_w ?? 0), 0),
    unknownWatts: loads.filter(device => device.power_draw_w === null && !["shelf", "cable-management", "blank", "reserved", "patch-panel"].includes(device.role)).length,
  };
}

export type PortPattern = { pattern: string; kind: PortKind };
export const MAX_PORTS = 256;

/** `Gi1/0/[1-48]` becomes 48 ports; a pattern without a range is one port. */
export function expandPorts(patterns: PortPattern[]): Port[] {
  const ports: Port[] = [];
  for (const { pattern, kind } of patterns) {
    const text = pattern.trim();
    if (!text) continue;
    const range = /^(.*)\[(\d+)-(\d+)\](.*)$/.exec(text);
    if (!range) { ports.push({ name: text, kind }); continue; }
    const [, before, from, to, after] = range;
    const start = Number(from), end = Number(to);
    if (end < start || end - start >= MAX_PORTS) throw new Error(`“${text}” needs a range of 1 to ${MAX_PORTS} ports, lowest number first.`);
    for (let value = start; value <= end; value++) ports.push({ name: `${before}${String(value).padStart(from.length > 1 && from.startsWith("0") ? from.length : 1, "0")}${after}`, kind });
  }
  if (ports.length > MAX_PORTS) throw new Error(`A device can have at most ${MAX_PORTS} ports.`);
  const seen = new Set<string>();
  for (const { name } of ports) {
    if (seen.has(name.toLowerCase())) throw new Error(`Port ${name} is listed twice.`);
    seen.add(name.toLowerCase());
  }
  return ports;
}

/** The shortest patterns that expand back to exactly these ports, in order. */
export function compressPorts(ports: Port[]): PortPattern[] {
  const patterns: PortPattern[] = [];
  for (let index = 0; index < ports.length;) {
    const { name, kind } = ports[index];
    const match = /^(.*?)(0|[1-9]\d*)$/.exec(name);
    let end = index;
    if (match && !/\d$/.test(match[1])) while (ports[end + 1]?.kind === kind && ports[end + 1].name === `${match[1]}${Number(match[2]) + end + 1 - index}`) end++;
    patterns.push({ pattern: match && end > index ? `${match[1]}[${match[2]}-${Number(match[2]) + end - index}]` : name, kind });
    index = end + 1;
  }
  return patterns;
}

const isPower = (kind: PortKind) => kind === "power-inlet" || kind === "power-outlet";
/** Outlets feed inlets; every other port connects to any port that carries data. */
export const portsConnect = (left: PortKind, right: PortKind) => isPower(left) || isPower(right) ? isPower(left) && isPower(right) && left !== right : true;
export const defaultCableKind = (kind: PortKind) => isPower(kind) ? "power" : kind === "fiber" ? "fiber" : kind === "console" ? "console" : "copper";

export const portKey = (deviceId: string, port: string) => JSON.stringify([deviceId, port]);
export function cablesByPort(cables: Cable[]): Map<string, Cable> {
  return new Map(cables.flatMap(cable => [[portKey(cable.a_device_id, cable.a_port), cable], [portKey(cable.b_device_id, cable.b_port), cable]] as const));
}
export function farEnd(cable: Cable, deviceId: string, port: string) {
  return cable.a_device_id === deviceId && cable.a_port === port
    ? { deviceId: cable.b_device_id, port: cable.b_port } : { deviceId: cable.a_device_id, port: cable.a_port };
}

const generic = (name: string, role: string, u_height: number, ports: PortPattern[] = [], full_depth = true): Hardware =>
  ({ name, role, manufacturer: null, model: null, u_height, full_depth, power_draw_w: null, ports: expandPorts(ports) });
const power: PortPattern = { pattern: "PSU [1-2]", kind: "power-inlet" };
/** Starting points for a new library; no make, model or power figure is implied. */
export const GENERIC_HARDWARE: Hardware[] = [
  generic("1U server", "server", 1, [{ pattern: "NIC [1-2]", kind: "network" }, { pattern: "BMC", kind: "network" }, power]),
  generic("2U server", "server", 2, [{ pattern: "NIC [1-4]", kind: "network" }, { pattern: "BMC", kind: "network" }, power]),
  generic("24-port switch", "switch", 1, [{ pattern: "Port [1-24]", kind: "network" }, { pattern: "SFP [1-4]", kind: "fiber" }, { pattern: "Console", kind: "console" }, { pattern: "Power", kind: "power-inlet" }], false),
  generic("48-port switch", "switch", 1, [{ pattern: "Port [1-48]", kind: "network" }, { pattern: "SFP [1-4]", kind: "fiber" }, { pattern: "Console", kind: "console" }, { pattern: "Power", kind: "power-inlet" }], false),
  generic("Firewall", "firewall", 1, [{ pattern: "WAN [1-2]", kind: "network" }, { pattern: "LAN [1-8]", kind: "network" }, { pattern: "Power", kind: "power-inlet" }], false),
  generic("24-port patch panel", "patch-panel", 1, [{ pattern: "Port [1-24]", kind: "network" }], false),
  generic("48-port patch panel", "patch-panel", 2, [{ pattern: "Port [1-48]", kind: "network" }], false),
  generic("2U UPS", "ups", 2, [{ pattern: "Input", kind: "power-inlet" }, { pattern: "Outlet [1-6]", kind: "power-outlet" }]),
  generic("1U PDU", "pdu", 1, [{ pattern: "Input", kind: "power-inlet" }, { pattern: "Outlet [1-8]", kind: "power-outlet" }], false),
  generic("Vertical PDU (0U)", "pdu", 0, [{ pattern: "Input", kind: "power-inlet" }, { pattern: "Outlet [1-24]", kind: "power-outlet" }], false),
  generic("Shelf", "shelf", 1),
  generic("Cable management", "cable-management", 1, [], false),
  generic("Blank panel", "blank", 1, [], false),
  generic("Reserved space", "reserved", 1),
];

export const RACK_WORKFLOWS = {
  saveRack: "functions/racks.py::docs_save_rack", deleteRack: "functions/racks.py::docs_delete_rack",
  saveDevice: "functions/racks.py::docs_save_rack_device", deleteDevice: "functions/racks.py::docs_delete_rack_device",
  saveCable: "functions/racks.py::docs_save_rack_cable", deleteCable: "functions/racks.py::docs_delete_rack_cable",
  saveType: "functions/racks.py::docs_save_rack_device_type", deleteType: "functions/racks.py::docs_delete_rack_device_type",
} as const;
