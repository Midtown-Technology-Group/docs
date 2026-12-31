import { describe, expect, it } from "vitest";
import { GENERIC_HARDWARE, cablesByPort, compressPorts, expandPorts, farEnd, fits, openPositions, overlaps, portKey, portsConnect, positionLabel, rackUsage, type Cable, type RackDevice } from "./racks";

const device = (patch: Partial<RackDevice>): RackDevice => ({
  id: "d", organization_id: "o", name: "Device", role: "server", status: "active", rack_id: "r", position_u: 1, u_height: 1, face: "front", full_depth: true,
  manufacturer: null, model: null, serial_number: null, asset_tag: null, asset_id: null, power_draw_w: null, ports: [], notes: null, ...patch,
});
const rack = { height_u: 6, top_down: false };

describe("rack space", () => {
  it("lets half-depth equipment share a unit only from opposite sides", () => {
    const front = device({ full_depth: false });
    expect(overlaps(front, device({ full_depth: false, face: "rear" }))).toBe(false);
    expect(overlaps(front, device({ full_depth: false }))).toBe(true);
    expect(overlaps(front, device({ full_depth: true, face: "rear" }))).toBe(true);
    expect(overlaps(front, device({ position_u: 2 }))).toBe(false);
  });

  it("offers every position that stays inside the rack and clear of other equipment", () => {
    const others = [device({ position_u: 3 })];
    expect(openPositions(rack, { u_height: 2, full_depth: true, face: "front" }, others)).toEqual([1, 4, 5]);
    expect(fits(rack, device({ position_u: 6, u_height: 2 }), [])).toBe(false);
  });

  it("names positions as the rack is labelled", () => {
    const server = device({ position_u: 1, u_height: 2 });
    expect(positionLabel(rack, server)).toBe("U1–2");
    expect(positionLabel({ ...rack, top_down: true }, server)).toBe("U5–6");
    expect(positionLabel(rack, device({ position_u: null, u_height: 0 }))).toBe("0U");
  });

  it("counts shared units once and leaves power sources out of the load", () => {
    const usage = rackUsage(rack, [
      device({ full_depth: false, power_draw_w: 100 }), device({ full_depth: false, face: "rear", power_draw_w: null }),
      device({ position_u: 2, u_height: 2, role: "ups", power_draw_w: 1500 }), device({ position_u: 4, role: "blank" }),
    ]);
    expect(usage).toEqual({ used: 4, free: 2, watts: 100, unknownWatts: 1 });
  });
});

describe("ports", () => {
  it("expands ranges and compresses them back without changing a name or the order", () => {
    const patterns = [{ pattern: "Gi1/0/[1-48]", kind: "network" as const }, { pattern: "SFP [1-4]", kind: "fiber" as const }, { pattern: "Console", kind: "console" as const }];
    const ports = expandPorts(patterns);
    expect(ports).toHaveLength(53);
    expect(ports[47]).toEqual({ name: "Gi1/0/48", kind: "network" });
    expect(compressPorts(ports)).toEqual(patterns);
    const awkward = ["01", "02", "9", "10", "A1", "A3", "A2", "1.1", "1.2", "x0", "x1"].map(name => ({ name, kind: "network" as const }));
    expect(expandPorts(compressPorts(awkward))).toEqual(awkward);
    for (const item of GENERIC_HARDWARE) expect(expandPorts(compressPorts(item.ports))).toEqual(item.ports);
  });

  it("keeps leading zeros and refuses ranges that are backwards, too long or repeated", () => {
    expect(expandPorts([{ pattern: "p[08-10]", kind: "network" }]).map(port => port.name)).toEqual(["p08", "p09", "p10"]);
    expect(() => expandPorts([{ pattern: "p[4-1]", kind: "network" }])).toThrow("lowest number first");
    expect(() => expandPorts([{ pattern: "p[1-999999999]", kind: "network" }])).toThrow("256");
    expect(() => expandPorts([{ pattern: "p[1-3]", kind: "network" }, { pattern: "P2", kind: "network" }])).toThrow("listed twice");
  });

  it("connects outlets only to inlets and finds the far end from either side", () => {
    expect(portsConnect("power-outlet", "power-inlet")).toBe(true);
    expect(portsConnect("power-outlet", "power-outlet")).toBe(false);
    expect(portsConnect("power-inlet", "network")).toBe(false);
    expect(portsConnect("fiber", "network")).toBe(true);
    const cable = { id: "c", a_device_id: "a", a_port: "1", b_device_id: "a", b_port: "2" } as Cable;
    const found = cablesByPort([cable]);
    expect(found.get(portKey("a", "2"))).toBe(cable);
    expect(farEnd(cable, "a", "2")).toEqual({ deviceId: "a", port: "1" });
    expect(farEnd(cable, "a", "1")).toEqual({ deviceId: "a", port: "2" });
  });
});
