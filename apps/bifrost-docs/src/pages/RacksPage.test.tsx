import "@testing-library/jest-dom/vitest";
import { cleanup, createEvent, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ rows: {} as Record<string, Array<{ id: string; data: Record<string, unknown> }>>, run: vi.fn(), access: { all_types: true, types: [] as string[] } }));
vi.mock("bifrost", () => ({
  tables: {
    query: async (table: string, options: { where?: Record<string, unknown>; offset?: number }) => {
      const rows = (mocks.rows[table] ?? []).filter(row => Object.entries(options.where ?? {}).every(([key, value]) => row.data[key] === value));
      return { table_id: `${table}-id`, documents: rows.slice(options.offset ?? 0), total: rows.length };
    },
    get: async (table: string, id: string) => mocks.rows[table]?.find(row => row.id === id) ?? null,
    subscribe: () => () => undefined,
  },
  useWorkflowMutation: (ref: string) => ({ mutate: async (params: unknown) => ref.endsWith("docs_my_access") ? mocks.access : mocks.run(ref.split("::")[1], params), loading: false }),
  useBifrostContext: () => ({}),
}));
vi.mock("@/components/layout/useDocsOrganizations", () => ({ useDocsOrganizations: () => ({ organizations: [{ id: "org-a", name: "Contoso" }, { id: "org-b", name: "Fabrikam" }], selected: { id: "org-a", name: "Contoso" }, organizationId: "org-a", isProvider: true, viewerId: "viewer", mode: { kind: "picker" } }) }));

import { clearDataCache } from "@/lib/data";
import { RackDeviceRedirect, RackPage, RacksPage } from "./RacksPage";

const rack = (id: string, patch: Record<string, unknown> = {}) => ({ id, data: { organization_id: "org-a", name: `Rack ${id}`, status: "active", height_u: 10, top_down: false, location_id: null, room: null, serial_number: null, asset_tag: null, power_capacity_w: 1000, notes: null, ...patch } });
const device = (id: string, patch: Record<string, unknown> = {}) => ({ id, data: { organization_id: "org-a", name: id, role: "server", status: "active", rack_id: "r1", position_u: 1, u_height: 1, face: "front", full_depth: true, manufacturer: null, model: null, serial_number: null, asset_tag: null, asset_id: null, power_draw_w: 200, ports: [], notes: null, ...patch } });
// Keys in the order the platform returns stored JSON.
const network = (name: string) => ({ kind: "network", name });

function Where() { const { pathname, search } = useLocation(); return <output data-testid="where">{pathname + search}</output>; }
function open(path: string, canWrite = true) {
  return render(<MemoryRouter initialEntries={[path]}><Routes>
    <Route path="/org/:orgId/racks" element={<RacksPage canWrite={canWrite} />} /><Route path="/org/:orgId/racks/:id" element={<RackPage canWrite={canWrite} />} />
    <Route path="/org/:orgId/rack-devices/:id" element={<RackDeviceRedirect />} /><Route path="/global/racks" element={<RacksPage canWrite={false} />} />
  </Routes><Where /></MemoryRouter>);
}

beforeEach(() => {
  clearDataCache();
  mocks.run.mockReset().mockResolvedValue({ id: "saved" });
  mocks.access = { all_types: true, types: [] };
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  mocks.rows = {
    "docs-racks": [rack("r1"), rack("r2", { organization_id: "org-b", name: "Remote rack" })],
    "docs-rack-devices": [
      device("server", { position_u: 3, u_height: 2, ports: [network("eth0"), network("eth1")] }),
      device("switch", { role: "switch", position_u: 8, full_depth: false, ports: [network("1"), network("2")] }),
      device("spare", { rack_id: null, position_u: null, ports: [network("a")] }),
    ],
    "docs-rack-cables": [{ id: "c1", data: { organization_id: "org-a", a_device_id: "switch", a_port: "1", b_device_id: "server", b_port: "eth0", kind: "copper", status: "connected", label: "Uplink", color: "blue", length_cm: 150, notes: null } }],
  };
});
afterEach(cleanup);

describe("rack elevation", () => {
  it("shows full-depth equipment on both sides and half-depth equipment only where it is mounted", async () => {
    open("/org/org-a/racks/r1");
    const front = await screen.findByRole("region", { name: "Front of Rack r1" });
    const rear = screen.getByRole("region", { name: "Rear of Rack r1" });
    expect(within(front).getByRole("button", { name: "server, Server, U3–4" })).toBeVisible();
    expect(within(rear).getByRole("button", { name: "server, Server, U3–4, mounted from the front" })).toBeVisible();
    expect(within(front).getByRole("button", { name: /switch/ })).toBeVisible();
    expect(within(rear).queryByRole("button", { name: /switch/ })).toBeNull();
    expect(screen.getByText("3 of 10U")).toBeVisible();
    expect(screen.getByText("400 of 1,000 W")).toBeVisible();
  });

  it("moves dragged equipment to the unit under the pointer and refuses occupied space", async () => {
    open("/org/org-a/racks/r1");
    const front = await screen.findByRole("region", { name: "Front of Rack r1" });
    const grid = front.querySelector<HTMLElement>(".rack-grid")!;
    grid.getBoundingClientRect = () => ({ top: 0, height: 100, left: 0, width: 100, bottom: 100, right: 100, x: 0, y: 0, toJSON: () => "" });
    const transfer = { setData: vi.fn(), effectAllowed: "", dropEffect: "" };
    // jsdom has no DragEvent, so the pointer position is set on the event itself.
    const drag = (type: "dragOver" | "drop", y: number) => { const event = createEvent[type](grid, { dataTransfer: transfer }); Object.defineProperty(event, "clientY", { value: y }); fireEvent(grid, event); };
    fireEvent.dragStart(screen.getByRole("button", { name: "spare 1U" }), { dataTransfer: transfer });
    drag("dragOver", 25);
    expect(screen.getByText("Does not fit")).toBeVisible();
    drag("drop", 25);
    expect(mocks.run).not.toHaveBeenCalled();
    fireEvent.dragStart(screen.getByRole("button", { name: "spare 1U" }), { dataTransfer: transfer });
    drag("drop", 5);
    await waitFor(() => expect(mocks.run).toHaveBeenCalledWith("docs_save_rack_device", { organization_id: "org-a", device_id: "spare", values: { rack_id: "r1", position_u: 10, face: "front" } }));
  });

  it("shows why a move was rejected", async () => {
    mocks.run.mockRejectedValue(new Error("U10 is already used by backup"));
    open("/org/org-a/racks/r1");
    const front = await screen.findByRole("region", { name: "Front of Rack r1" });
    const grid = front.querySelector<HTMLElement>(".rack-grid")!;
    grid.getBoundingClientRect = () => ({ top: 0, height: 100, left: 0, width: 100, bottom: 100, right: 100, x: 0, y: 0, toJSON: () => "" });
    const transfer = { setData: vi.fn(), effectAllowed: "", dropEffect: "" };
    fireEvent.dragStart(screen.getByRole("button", { name: "spare 1U" }), { dataTransfer: transfer });
    const drop = createEvent.drop(grid, { dataTransfer: transfer }); Object.defineProperty(drop, "clientY", { value: 5 }); fireEvent(grid, drop);
    expect(await screen.findByRole("alert")).toHaveTextContent("U10 is already used by backup");
  });

  it("gives readers the same picture without any way to change it", async () => {
    open("/org/org-a/racks/r1?device=server", false);
    const drawer = await screen.findByRole("dialog", { name: "server" });
    expect(within(drawer).queryByRole("button", { name: /Edit|Delete|Connect eth1|Remove/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Add equipment/ })).toBeNull();
    expect(screen.getAllByRole("button", { name: /^switch/ })[0]).toHaveAttribute("draggable", "false");
  });
});

describe("rack equipment", () => {
  it("adds generic hardware to the open unit nearest the one chosen", async () => {
    open("/org/org-a/racks/r1");
    fireEvent.click(await screen.findByRole("button", { name: "Add equipment at U5, front" }));
    const dialog = screen.getByRole("dialog", { name: "Add equipment" });
    fireEvent.click(within(dialog).getByRole("combobox", { name: /Start from/ }));
    fireEvent.click(await screen.findByRole("option", { name: /48-port patch panel/ }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Add equipment" }));
    await waitFor(() => expect(mocks.run).toHaveBeenCalled());
    const [name, params] = mocks.run.mock.calls[0];
    expect(name).toBe("docs_save_rack_device");
    expect(params.values).toMatchObject({ name: "48-port patch panel", role: "patch-panel", rack_id: "r1", position_u: 5, u_height: 2, face: "front", full_depth: false });
    expect(params.values.ports).toHaveLength(48);
  });

  it("lists connections from both ends and opens the far end", async () => {
    open("/org/org-a/racks/r1?device=server");
    const drawer = await screen.findByRole("dialog", { name: "server" });
    expect(within(drawer).getByRole("region", { name: "Ports (1 of 2 connected)" })).toBeVisible();
    fireEvent.click(within(drawer).getByRole("button", { name: "switch, 1" }));
    expect(await screen.findByRole("dialog", { name: "switch" })).toBeVisible();
    expect(screen.getByTestId("where")).toHaveTextContent("/org/org-a/racks/r1?device=switch");
  });

  it("connects a port only to open ports", async () => {
    open("/org/org-a/racks/r1?device=server");
    fireEvent.click(await screen.findByRole("button", { name: "Connect eth1" }));
    const dialog = screen.getByRole("dialog", { name: "Connect port" });
    fireEvent.click(within(dialog).getByRole("combobox", { name: /Connect to/ }));
    fireEvent.click(await screen.findByRole("option", { name: /switch/ }));
    fireEvent.click(within(dialog).getByRole("combobox", { name: /^Port/ }));
    const ports = await screen.findAllByRole("option");
    expect(ports.map(item => item.textContent)).toEqual([expect.stringMatching(/^2/)]);
    fireEvent.click(ports[0]);
    fireEvent.click(within(dialog).getByRole("button", { name: "Connect" }));
    await waitFor(() => expect(mocks.run).toHaveBeenCalledWith("docs_save_rack_cable", expect.objectContaining({ values: expect.objectContaining({ a_device_id: "server", a_port: "eth1", b_device_id: "switch", b_port: "2", kind: "copper" }) })));
  });
});

describe("editing", () => {
  it("sends only what changed, and nothing when nothing did", async () => {
    open("/org/org-a/racks/r1?device=server");
    fireEvent.click(await screen.findByRole("button", { name: "Edit or move" }));
    fireEvent.change(screen.getByLabelText("Notes"), { target: { value: "Checked" } });
    fireEvent.click(screen.getByRole("button", { name: "Save equipment" }));
    await waitFor(() => expect(mocks.run).toHaveBeenCalledWith("docs_save_rack_device", { organization_id: "org-a", device_id: "server", values: { notes: "Checked" } }));
    mocks.run.mockClear();
    fireEvent.click(await screen.findByRole("button", { name: "Edit or move" }));
    fireEvent.click(screen.getByRole("button", { name: "Save equipment" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Edit equipment" })).toBeNull());
    expect(mocks.run).not.toHaveBeenCalled();
  });

  it("leaves the position alone when someone else rearranged the rack", async () => {
    // "server" was opened at U3–4, which other equipment has since taken.
    mocks.rows["docs-rack-devices"].push(device("newcomer", { position_u: 3 }));
    open("/org/org-a/racks/r1?device=server");
    fireEvent.click(await screen.findByRole("button", { name: "Edit or move" }));
    fireEvent.change(screen.getByLabelText("Notes"), { target: { value: "Checked" } });
    fireEvent.click(screen.getByRole("button", { name: "Save equipment" }));
    await waitFor(() => expect(mocks.run).toHaveBeenCalledWith("docs_save_rack_device", { organization_id: "org-a", device_id: "server", values: { notes: "Checked" } }));
  });

  it("sends a position with its rack, and a port with its device", async () => {
    open("/org/org-a/racks/r1?device=server");
    fireEvent.click(await screen.findByRole("button", { name: "Edit or move" }));
    fireEvent.click(screen.getByRole("combobox", { name: /Position/ }));
    fireEvent.click(await screen.findByRole("option", { name: "U5–6" }));
    fireEvent.click(screen.getByRole("button", { name: "Save equipment" }));
    await waitFor(() => expect(mocks.run).toHaveBeenCalledWith("docs_save_rack_device", { organization_id: "org-a", device_id: "server", values: { rack_id: "r1", position_u: 5, face: "front" } }));
    mocks.run.mockClear();
    fireEvent.click(await screen.findByRole("button", { name: "Cable on eth0" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Edit cable" }));
    fireEvent.click(within(screen.getByRole("dialog", { name: "Edit cable" })).getByRole("combobox", { name: /^Port/ }));
    fireEvent.click(await screen.findByRole("option", { name: /^2/ }));
    fireEvent.click(screen.getByRole("button", { name: "Save cable" }));
    await waitFor(() => expect(mocks.run).toHaveBeenCalledWith("docs_save_rack_cable", { organization_id: "org-a", cable_id: "c1", values: { a_device_id: "switch", a_port: "2" } }));
  });

  it("keeps a cable's direction when it is edited from the other end", async () => {
    open("/org/org-a/racks/r1?device=server");
    fireEvent.click(await screen.findByRole("button", { name: "Cable on eth0" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Edit cable" }));
    fireEvent.change(within(screen.getByRole("dialog", { name: "Edit cable" })).getByLabelText("Label"), { target: { value: "C-9" } });
    fireEvent.click(screen.getByRole("button", { name: "Save cable" }));
    await waitFor(() => expect(mocks.run).toHaveBeenCalledWith("docs_save_rack_cable", { organization_id: "org-a", cable_id: "c1", values: { label: "C-9" } }));
  });

  it("does not save the equipment when the asset search is submitted", async () => {
    open("/org/org-a/racks/r1?device=server");
    fireEvent.click(await screen.findByRole("button", { name: "Edit or move" }));
    fireEvent.click(screen.getByRole("button", { name: "Choose record" }));
    fireEvent.submit((await screen.findByRole("textbox", { name: "Search query" })).closest("form")!);
    expect(mocks.run).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "Edit equipment", hidden: true })).toBeInTheDocument();
  });

  it("closes only the innermost dialog on Escape", async () => {
    open("/org/org-a/racks/r1?device=server");
    fireEvent.click(await screen.findByRole("button", { name: "Edit or move" }));
    const dialog = screen.getByRole("dialog", { name: "Edit equipment" });
    fireEvent(dialog, new Event("cancel", { bubbles: true, cancelable: true }));
    expect(screen.queryByRole("dialog", { name: "Edit equipment" })).toBeNull();
    expect(screen.getByRole("dialog", { name: "server" })).toBeInTheDocument();
  });
});

describe("rack lists", () => {
  it("shows one organization's racks and the equipment without a place", async () => {
    open("/org/org-a/racks");
    expect(await screen.findByRole("link", { name: "Open Rack r1" })).toBeVisible();
    expect(screen.queryByText("Remote rack")).toBeNull();
    expect(screen.getByRole("button", { name: "spare 1U" })).toBeVisible();
  });

  it("shows every organization's racks on the global page without edit controls", async () => {
    open("/global/racks");
    expect(await screen.findByText("Fabrikam")).toBeVisible();
    expect(screen.queryByRole("button", { name: "New rack" })).toBeNull();
  });

  it("says so when the viewer's access leaves racks out", async () => {
    mocks.access = { all_types: false, types: ["documents"] };
    open("/org/org-z/racks");
    expect(await screen.findByText("Racks are not available")).toBeVisible();
  });

  it("sends a search result for equipment to the rack that holds it", async () => {
    open("/org/org-a/rack-devices/server");
    await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent("/org/org-a/racks/r1?device=server"));
  });
});
