import asyncio
import re
from pathlib import Path
from types import SimpleNamespace

import pytest
import yaml
from bifrost import UserError

from functions import racks as workflows
from modules import docs_access, racks, record_journal

ORG = "00000000-0000-0000-0000-000000000099"
OTHER = "00000000-0000-0000-0000-000000000098"
ROOT = Path(__file__).parents[1]


class FakeTables:
    def __init__(self):
        self.rows = {}
        self.next = 0

    def table(self, name):
        return self.rows.setdefault(name, {})

    async def get(self, table, row_id, scope=None):
        data = self.table(table).get(row_id)
        return SimpleNamespace(id=row_id, data=dict(data)) if data is not None else None

    async def insert(self, table, data, id=None, scope=None):
        self.next += 1
        row_id = id or f"row-{self.next}"
        if row_id in self.table(table):
            raise RuntimeError("409")
        self.table(table)[row_id] = dict(data)
        return SimpleNamespace(id=row_id, data=data)

    async def upsert(self, table, row_id, data, scope=None):
        self.table(table)[row_id] = dict(data)

    async def update(self, table, row_id, data, scope=None):
        if row_id not in self.table(table):
            return None
        self.table(table)[row_id].update(data)
        return SimpleNamespace(id=row_id, data=self.table(table)[row_id])

    async def delete_document(self, table, row_id, scope=None):
        return self.table(table).pop(row_id, None) is not None

    async def query(self, table, where=None, after_document_id="", limit=100, **_):
        await asyncio.sleep(0)  # let concurrent writers interleave as they do on the platform
        rows = [(key, value) for key, value in sorted(self.table(table).items())
                if key > after_document_id and all(value.get(k) == v for k, v in (where or {}).items())]
        return SimpleNamespace(documents=[SimpleNamespace(id=key, data=dict(value)) for key, value in rows[:limit]])


@pytest.fixture
def store(monkeypatch, docs_grants):
    fake = FakeTables()
    docs_grants.type_keys.append("racks")
    caller = SimpleNamespace(user_id="user-1", original_user_id=None, org_id=ORG, organization=SimpleNamespace(is_provider=True), name="Tester", email="")
    for module in (workflows, record_journal):
        monkeypatch.setattr(module, "tables", fake)
    monkeypatch.setattr(workflows, "context", caller)
    monkeypatch.setattr(docs_access, "context", caller)
    monkeypatch.setattr(docs_access, "caller_is_provider", lambda *_: caller.organization.is_provider)
    fake.caller = caller
    return fake


def run(coroutine):
    return asyncio.run(coroutine)


def rack(**values):
    return run(workflows.docs_save_rack(ORG, {"name": "Rack A", "height_u": 10, **values}))["id"]


def device(name, **values):
    return run(workflows.docs_save_rack_device(ORG, {"name": name, **values}))["id"]


NETWORK = [{"name": "eth0", "kind": "network"}, {"name": "eth1", "kind": "network"}]


def test_equipment_cannot_share_a_unit_unless_it_mounts_from_opposite_sides(store):
    rack_id = rack()
    device("Server", rack_id=rack_id, position_u=3, u_height=2)
    for unit in (3, 4):
        with pytest.raises(UserError, match=f"U{unit} is already used by Server"):
            device("Clash", rack_id=rack_id, position_u=unit)
    device("Above", rack_id=rack_id, position_u=5, full_depth=False, face="front")
    device("Behind", rack_id=rack_id, position_u=5, full_depth=False, face="rear")
    with pytest.raises(UserError, match="U5 is already used"):
        device("Deep", rack_id=rack_id, position_u=5, full_depth=True)


@pytest.mark.parametrize("position,height", [(10, 2), (11, 1)])
def test_equipment_must_fit_inside_the_rack(store, position, height):
    with pytest.raises(UserError, match="does not fit"):
        device("Tall", rack_id=rack(), position_u=position, u_height=height)


def test_conflicts_use_the_labels_printed_on_a_top_down_rack(store):
    rack_id = rack(top_down=True)
    device("Top", rack_id=rack_id, position_u=10)
    with pytest.raises(UserError, match="U1 is already used by Top"):
        device("Clash", rack_id=rack_id, position_u=10)


def test_zero_u_and_unracked_equipment_hold_no_position(store):
    rack_id = rack()
    device("Server", rack_id=rack_id, position_u=1, u_height=10)
    pdu = device("PDU", rack_id=rack_id, u_height=0, position_u=1)
    loose = device("Spare", position_u=4)
    rows = store.table(workflows.DEVICES_TABLE)
    assert (rows[pdu]["rack_id"], rows[pdu]["position_u"]) == (rack_id, None)
    assert (rows[loose]["rack_id"], rows[loose]["position_u"]) == (None, None)
    with pytest.raises(UserError, match="Choose a position"):
        device("Nowhere", rack_id=rack_id)


def test_only_one_of_two_simultaneous_placements_wins(store, monkeypatch):
    rack_id = rack()

    async def both():
        return await asyncio.gather(*(workflows.docs_save_rack_device(ORG, {"name": name, "rack_id": rack_id, "position_u": 1}) for name in "AB"), return_exceptions=True)
    results = run(both())
    assert sorted(type(item).__name__ for item in results) == ["UserError", "dict"]
    assert len(store.table(workflows.DEVICES_TABLE)) == 1
    assert store.table(record_journal.JOURNAL) == {}  # every lock is released


def test_moving_keeps_other_fields_and_records_where_it_came_from(store):
    first, second = rack(), rack(name="Rack B")
    server = device("Server", rack_id=first, position_u=2, serial_number="S1")
    run(workflows.docs_save_rack_device(ORG, {"rack_id": second, "position_u": 7}, server))
    row = store.table(workflows.DEVICES_TABLE)[server]
    assert (row["rack_id"], row["position_u"], row["serial_number"]) == (second, 7, "S1")
    event = [item for item in store.table(workflows.AUDIT_TABLE).values() if item["event_type"] == "rack_device.updated"][-1]
    assert event["metadata"]["from"] == {"rack_id": first, "position_u": 2, "face": "front"}
    before = len(store.table(workflows.AUDIT_TABLE))
    run(workflows.docs_save_rack_device(ORG, {"position_u": 7}, server))
    assert len(store.table(workflows.AUDIT_TABLE)) == before


def test_moving_equipment_out_waits_for_the_rack_it_leaves(store, monkeypatch):
    # Deleting a rack unracks what it holds; a move out must not be undone by it.
    first, second = rack(), rack(name="Rack B")
    server = device("Server", rack_id=first, position_u=2)
    held = []
    real = record_journal.exclusive
    monkeypatch.setattr(record_journal, "exclusive", lambda org, kind, record_id: held.append((kind, record_id)) or real(org, kind, record_id))
    run(workflows.docs_save_rack_device(ORG, {"rack_id": second, "position_u": 1}, server))
    assert {("rack", first), ("rack", second), ("rack-device", server)} == set(held)
    assert held == sorted(held)


def test_a_rack_cannot_shrink_below_its_equipment(store):
    rack_id = rack()
    device("Top", rack_id=rack_id, position_u=9, u_height=2)
    with pytest.raises(UserError, match="above 9U"):
        run(workflows.docs_save_rack(ORG, {"height_u": 9}, rack_id))


def test_deleting_a_rack_keeps_its_equipment_only_when_asked(store):
    rack_id = rack()
    server = device("Server", rack_id=rack_id, position_u=1)
    with pytest.raises(UserError, match="still holds 1 device$"):
        run(workflows.docs_delete_rack(ORG, rack_id))
    assert run(workflows.docs_delete_rack(ORG, rack_id, True))["unracked"] == 1
    assert store.table(workflows.DEVICES_TABLE)[server]["rack_id"] is None
    assert store.table(workflows.RACKS_TABLE) == {}


def cable(a, b, a_port="eth0", b_port="eth0", **values):
    return run(workflows.docs_save_rack_cable(ORG, {"a_device_id": a, "a_port": a_port, "b_device_id": b, "b_port": b_port, **values}))["id"]


def test_each_port_takes_one_cable(store):
    a, b, c = (device(name, ports=NETWORK) for name in "ABC")
    first = cable(a, b)
    with pytest.raises(UserError, match="Port eth0 on B is already connected"):
        cable(b, c)
    with pytest.raises(UserError, match="no port named eth9"):
        cable(a, c, a_port="eth9")
    with pytest.raises(UserError, match="two different ports"):
        cable(c, c)
    run(workflows.docs_save_rack_cable(ORG, {"label": "Uplink"}, first))
    assert store.table(workflows.CABLES_TABLE)[first]["label"] == "Uplink"
    run(workflows.docs_delete_rack_cable(ORG, first))
    cable(b, c)


def test_power_connects_an_outlet_to_an_inlet(store):
    pdu = device("PDU", ports=[{"name": "1", "kind": "power-outlet"}, {"name": "2", "kind": "power-outlet"}])
    server = device("Server", ports=[{"name": "PSU", "kind": "power-inlet"}, {"name": "eth0", "kind": "network"}])
    with pytest.raises(UserError, match="one outlet to one inlet"):
        cable(pdu, pdu, "1", "2", kind="power")
    with pytest.raises(UserError, match="one outlet to one inlet"):
        cable(pdu, server, "1", "eth0", kind="power")
    with pytest.raises(UserError, match="need a power cable"):
        cable(pdu, server, "1", "PSU")
    cable(pdu, server, "1", "PSU", kind="power")


def test_a_connected_port_cannot_be_removed_and_deleting_a_device_removes_its_cables(store):
    a, b = (device(name, ports=NETWORK) for name in "AB")
    cable(a, b)
    with pytest.raises(UserError, match="Disconnect port eth0"):
        run(workflows.docs_save_rack_device(ORG, {"ports": NETWORK[1:]}, a))
    run(workflows.docs_save_rack_device(ORG, {"ports": NETWORK[:1]}, a))
    assert run(workflows.docs_delete_rack_device(ORG, a))["deleted_cables"] == 1
    assert store.table(workflows.CABLES_TABLE) == {}
    assert list(store.table(workflows.DEVICES_TABLE)) == [b]


def test_linked_records_must_belong_to_the_organization(store):
    store.table("docs-assets").update(mine={"organization_id": ORG, "flexible_asset_type_id": "t"}, theirs={"organization_id": OTHER, "flexible_asset_type_id": "t"})
    store.table("docs-locations")["theirs"] = {"organization_id": OTHER}
    with pytest.raises(UserError, match="asset no longer exists"):
        device("Server", asset_id="theirs")
    with pytest.raises(UserError, match="location no longer exists"):
        rack(location_id="theirs")
    server = device("Server", asset_id="mine")
    with pytest.raises(UserError, match="already linked"):
        device("Copy", asset_id="mine")
    run(workflows.docs_save_rack_device(ORG, {"notes": "same asset"}, server))


def test_restricted_assets_are_linked_only_by_administrators(store, docs_roles):
    store.table("docs-assets")["secret"] = {"organization_id": ORG, "flexible_asset_type_id": "t", "restricted": True}
    docs_roles.members["role-admin"].clear()
    with pytest.raises(UserError, match="restricted"):
        device("Server", asset_id="secret")


def test_records_of_another_organization_are_out_of_reach(store):
    store.table(workflows.RACKS_TABLE)["theirs"] = {"organization_id": OTHER, **racks.RACK_DEFAULTS, "name": "Theirs"}
    for call in (workflows.docs_save_rack(ORG, {"name": "Mine now"}, "theirs"), workflows.docs_delete_rack(ORG, "theirs"),
                 workflows.docs_save_rack_device(ORG, {"name": "X", "rack_id": "theirs", "position_u": 1})):
        with pytest.raises(UserError, match="no longer exists"):
            run(call)


BAD_ID = "../../docs-passwords/documents/secret"


@pytest.mark.parametrize("bad", [BAD_ID, "..", "a/b", "a%2fb", "a?scope=x", "a#b", "", "a\n", 7])
def test_ids_that_could_reach_another_table_are_refused(store, bad):
    a = device("A", ports=NETWORK)
    calls = [
        workflows.docs_delete_rack(ORG, bad), workflows.docs_delete_rack_device(ORG, bad), workflows.docs_delete_rack_cable(ORG, bad), workflows.docs_delete_rack_device_type(bad),
        workflows.docs_save_rack_cable(ORG, {"a_device_id": a, "a_port": "eth0", "b_device_id": bad, "b_port": "eth0"}),
    ]
    if bad:  # an empty ID means a new or cleared value in a save
        calls += [
            workflows.docs_save_rack(ORG, {"name": "R"}, bad), workflows.docs_save_rack_device(ORG, {"name": "D"}, bad), workflows.docs_save_rack_cable(ORG, {"label": "C"}, bad),
            workflows.docs_save_rack_device_type({"name": "T"}, bad), workflows.docs_save_rack(ORG, {"name": "R", "location_id": bad}),
            workflows.docs_save_rack_device(ORG, {"name": "D", "asset_id": bad}), workflows.docs_save_rack_device(ORG, {"name": "D", "rack_id": bad, "position_u": 1}),
        ]
    calls.append(workflows.docs_save_rack(bad, {"name": "R"}))
    before = {name: dict(rows) for name, rows in store.rows.items() if rows}
    for call in calls:
        with pytest.raises(UserError):
            run(call)
    assert {name: rows for name, rows in store.rows.items() if rows} == before


def test_moving_a_cable_holds_the_device_it_leaves(store, monkeypatch):
    # Deleting that device deletes its cables, and must not delete one already moved off it.
    a, b, c = (device(name, ports=NETWORK) for name in "ABC")
    link = cable(a, b)
    held = []
    real = record_journal.exclusive
    monkeypatch.setattr(record_journal, "exclusive", lambda org, kind, record_id: held.append((kind, record_id)) or real(org, kind, record_id))
    run(workflows.docs_save_rack_cable(ORG, {"a_device_id": c}, link))
    assert {("rack-device", item) for item in (a, b, c)} | {("rack-cable", link)} == set(held)


WRITES = [
    lambda: workflows.docs_save_rack(ORG, {"name": "R"}), lambda: workflows.docs_delete_rack(ORG, "r"),
    lambda: workflows.docs_save_rack_device(ORG, {"name": "D"}), lambda: workflows.docs_delete_rack_device(ORG, "d"),
    lambda: workflows.docs_save_rack_cable(ORG, {}), lambda: workflows.docs_delete_rack_cable(ORG, "c"),
]
LIBRARY = [lambda: workflows.docs_save_rack_device_type({"name": "T"}), lambda: workflows.docs_delete_rack_device_type("t")]


@pytest.mark.parametrize("write", WRITES)
def test_every_write_checks_role_grant_and_organization(store, docs_roles, docs_grants, write):
    store.caller.organization.is_provider = False
    store.caller.org_id = OTHER
    with pytest.raises(UserError, match="only in your own organization"):
        run(write())
    store.caller.org_id = ORG
    docs_grants.type_keys.remove("racks")
    docs_roles.members["role-admin"].clear()
    with pytest.raises(UserError, match="access does not include"):
        run(write())
    docs_roles.members["role-editor"].clear()
    with pytest.raises(UserError, match="requires Bifrost Docs Editor"):
        run(write())
    assert store.rows == {}


@pytest.mark.parametrize("write", LIBRARY)
def test_only_provider_editors_change_the_shared_library(store, docs_roles, write):
    store.caller.organization.is_provider = False
    with pytest.raises(UserError, match="Only provider staff"):
        run(write())
    store.caller.organization.is_provider = True
    docs_roles.members["role-admin"].clear()
    docs_roles.members["role-editor"].clear()
    with pytest.raises(UserError, match="requires Bifrost Docs Editor"):
        run(write())


def test_library_changes_leave_existing_equipment_alone(store):
    type_id = run(workflows.docs_save_rack_device_type({"name": "Switch", "ports": NETWORK, "u_height": 1}))["id"]
    server = device("Edge", ports=NETWORK)
    run(workflows.docs_save_rack_device_type({"u_height": 2}, type_id))
    assert store.table(workflows.TYPES_TABLE)[type_id]["u_height"] == 2
    assert store.table(workflows.TYPES_TABLE)[type_id]["name"] == "Switch"
    assert "organization_id" not in store.table(workflows.TYPES_TABLE)[type_id]
    run(workflows.docs_delete_rack_device_type(type_id))
    assert store.table(workflows.DEVICES_TABLE)[server]["u_height"] == 1


@pytest.mark.parametrize("values,message", [
    ({"name": " "}, "Name is required"), ({"name": "R", "height_u": True}, "whole number"), ({"name": "R", "height_u": None}, "whole number"),
    ({"name": "R", "height_u": 101}, "from 1 to 100"), ({"name": "R", "status": "gone"}, "valid status"), ({"name": "R", "organization_id": OTHER}, "cannot be edited"),
    ({"name": "R", "power_capacity_w": -1}, "whole number"), ({"name": "R", "top_down": "yes"}, "true or false"), ({}, "Supply the values"), ("x", "Supply the values"),
])
def test_rack_input_is_validated(values, message):
    with pytest.raises(UserError, match=message):
        racks.clean_rack(None, values)


@pytest.mark.parametrize("ports,message", [
    ([{"name": "a", "kind": "network"}, {"name": "A", "kind": "fiber"}], "listed twice"), ([{"name": "a", "kind": "usb"}], "valid port kind"),
    ([{"name": "a"}], "name and a kind"), ([{"name": str(i), "kind": "network"} for i in range(257)], "at most 256"), ("a", "at most 256"),
])
def test_port_input_is_validated(ports, message):
    with pytest.raises(UserError, match=message):
        racks.clean_ports(ports)


def test_customers_do_not_get_racks_until_granted():
    assert "racks" in docs_access.CORE_TYPES
    assert "racks" not in docs_access.DEFAULT_CUSTOMER_TYPES


def _table(name):
    return next(item for item in yaml.safe_load((ROOT / ".bifrost/tables.yaml").read_text())["tables"].values() if item["name"] == name)


def test_table_columns_match_what_is_stored_and_the_browser_only_reads():
    shapes = {
        workflows.RACKS_TABLE: {"organization_id", "name", *racks.RACK_DEFAULTS},
        workflows.DEVICES_TABLE: {"organization_id", "name", *racks.DEVICE_DEFAULTS},
        workflows.CABLES_TABLE: {"organization_id", *racks.CABLE_ENDS, *racks.CABLE_DEFAULTS},
        workflows.TYPES_TABLE: {"name", *racks.HARDWARE_DEFAULTS},
    }
    for name, columns in shapes.items():
        table = _table(name)
        assert {column["name"] for column in table["schema"]["columns"]} == columns
        bypass, read = table["policies"]
        assert bypass["when"] == {"user": "is_platform_admin"}
        assert read["actions"] == ["read"]
        if name != workflows.TYPES_TABLE:
            assert str(read["when"]).count("'racks'") == 2


def test_the_app_offers_exactly_the_values_the_workflows_accept():
    source = (ROOT / "apps/bifrost-docs/src/lib/racks.ts").read_text()
    for name in ("RACK_STATUSES", "DEVICE_STATUSES", "DEVICE_ROLES", "PORT_KINDS", "CABLE_KINDS", "CABLE_STATUSES"):
        block = re.search(rf"export const {name} = \[(.*?)\];", source, re.S).group(1)
        assert tuple(re.findall(r'option\("([^"]+)"', block)) == getattr(racks, name)
    colors = re.search(r"export const CABLE_COLORS = \[(.*?)\]", source).group(1)
    assert tuple(re.findall(r'"([^"]+)"', colors)) == racks.CABLE_COLORS[1:]
