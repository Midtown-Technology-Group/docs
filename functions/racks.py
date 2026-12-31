"""Racks, the equipment mounted in them, and the cables between their ports.

The browser reads these tables through the ``racks`` grant but never writes
them: two people placing equipment in the same unit, or patching the same port,
must be settled by one check made under a lock. Locks are held per rack, device
and linked asset, always in sorted order, so moves cannot deadlock.
"""

from __future__ import annotations

import re
import uuid
from contextlib import AsyncExitStack, asynccontextmanager
from typing import Any

from bifrost import UserError, context, workflow

from modules.record_tables import tables
from modules import assets, docs_access, racks, record_journal, revisions

RACKS_TABLE = "docs-racks"
DEVICES_TABLE = "docs-rack-devices"
CABLES_TABLE = "docs-rack-cables"
TYPES_TABLE = "docs-rack-device-types"
LOCATIONS_TABLE = "docs-locations"
AUDIT_TABLE = "docs-audit-events"
TYPE_KEY = "racks"
_PAGE = 500
# The SDK places IDs in request paths, so nothing that could change the path may pass.
_ID = re.compile(r"[A-Za-z0-9_-]{1,128}")


def _id(value: Any, noun: str) -> str:
    if not isinstance(value, str) or not _ID.fullmatch(value):
        raise UserError(f"Choose a valid {noun}")
    return value


async def _require_editor(organization_id: Any) -> str:
    """The organization, once the caller may edit its racks."""
    org = _id(organization_id, "Bifrost organization")
    if not docs_access.caller_is_provider(context) and org != str(getattr(context, "org_id", "") or ""):
        raise UserError("You can change racks only in your own organization")
    await docs_access.require_editor("Changing racks")
    await docs_access.require_type(org, TYPE_KEY)
    return org


async def _get(table: str, org: str, row_id: Any, noun: str) -> dict[str, Any]:
    row = await tables.get(table, _id(row_id, noun), scope=org)
    data = row.data if row is not None and isinstance(row.data, dict) else None
    if data is None or data.get("organization_id") != org:
        raise UserError(f"That {noun} no longer exists in this organization")
    return data


async def _rows(table: str, org: str, **where: Any) -> dict[str, dict[str, Any]]:
    found: dict[str, dict[str, Any]] = {}
    cursor = ""
    while True:
        page = await tables.query(table, where={"organization_id": org, **where}, scope=org,
                                  after_document_id=cursor, limit=_PAGE, skip_count=True)
        batch = list(page.documents or [])
        found.update((str(row.id), row.data) for row in batch if isinstance(row.data, dict) and row.data.get("organization_id") == org)
        if len(batch) < _PAGE:
            return found
        cursor = str(batch[-1].id)


async def _cables(org: str, device_id: str) -> dict[str, dict[str, Any]]:
    return {**await _rows(CABLES_TABLE, org, a_device_id=device_id), **await _rows(CABLES_TABLE, org, b_device_id=device_id)}


@asynccontextmanager
async def _locked(org: str, *targets: tuple[str, str | None]):
    async with AsyncExitStack() as stack:
        for kind, record_id in sorted({(kind, record_id) for kind, record_id in targets if record_id}):
            await stack.enter_async_context(record_journal.exclusive(org, kind, record_id))
        yield


async def _audit(org: str, event: str, entity_type: str, entity_id: str, name: str, metadata: dict[str, Any] | None = None) -> None:
    actor, actor_name = docs_access.audit_actor(context)
    await tables.insert(AUDIT_TABLE, {
        "organization_id": org, "event_type": f"{entity_type}.{event}", "entity_type": entity_type, "entity_id": entity_id,
        "summary": f"{event.capitalize()} {name}", "actor": actor or "workflow", "actor_name": actor_name,
        "occurred_at": revisions._now(), "metadata": metadata or {},
    }, scope=org)


def _changed(before: dict[str, Any], after: dict[str, Any]) -> list[str]:
    return sorted(key for key, value in after.items() if before.get(key) != value)


async def _store(table: str, org: str, row_id: str | None, before: dict[str, Any] | None, after: dict[str, Any],
                 entity_type: str, name: str, metadata: dict[str, Any] | None = None) -> str:
    """Create or patch one row and record it. An edit that changes nothing writes nothing."""
    if before is None:
        row_id = row_id or str(uuid.uuid4())
        await tables.insert(table, {"organization_id": org, **after}, id=row_id, scope=org)
        await _audit(org, "created", entity_type, row_id, name, metadata)
        return row_id
    assert row_id is not None
    changed = _changed(before, after)
    if changed:
        if await tables.update(table, row_id, {key: after[key] for key in changed}, scope=org) is None:
            raise UserError("The record no longer exists")
        await _audit(org, "updated", entity_type, row_id, name, {"fields": changed, **(metadata or {})})
    return row_id


@workflow(name="docs_save_rack", description="Create or edit a rack in one organization.", category="Bifrost Docs")
async def docs_save_rack(organization_id: str, values: dict[str, Any], rack_id: str | None = None) -> dict[str, Any]:
    org = await _require_editor(organization_id)
    async with _locked(org, ("rack", rack_id)):
        before = await _get(RACKS_TABLE, org, rack_id, "rack") if rack_id else None
        rack = racks.clean_rack(before, values)
        if rack["location_id"] and rack["location_id"] != (before or {}).get("location_id"):
            await docs_access.require_type(org, "locations")
            await _get(LOCATIONS_TABLE, org, rack["location_id"], "location")
        if before and rack["height_u"] < before["height_u"]:
            top = max((racks.units(device).stop - 1 for device in (await _rows(DEVICES_TABLE, org, rack_id=rack_id)).values()), default=0)
            if top > rack["height_u"]:
                raise UserError(f"Move the equipment above {rack['height_u']}U before shrinking this rack")
        saved = await _store(RACKS_TABLE, org, rack_id, before, rack, "rack", rack["name"])
    return {"id": saved, "organization_id": org}


@workflow(name="docs_delete_rack", description="Delete a rack, optionally keeping its equipment as unracked.", category="Bifrost Docs")
async def docs_delete_rack(organization_id: str, rack_id: str, unrack_devices: bool = False) -> dict[str, Any]:
    org = await _require_editor(organization_id)
    rack_id = _id(rack_id, "rack")
    async with _locked(org, ("rack", rack_id)):
        rack = await _get(RACKS_TABLE, org, rack_id, "rack")
        mounted = await _rows(DEVICES_TABLE, org, rack_id=rack_id)
        if mounted and unrack_devices is not True:
            raise UserError(f"This rack still holds {len(mounted)} device{'' if len(mounted) == 1 else 's'}")
        for device_id in sorted(mounted):
            # Every move into or out of this rack needs the lock held here, so none of these can be elsewhere.
            await tables.update(DEVICES_TABLE, device_id, {"rack_id": None, "position_u": None}, scope=org)
        await tables.delete_document(RACKS_TABLE, rack_id, scope=org)
        await _audit(org, "deleted", "rack", rack_id, str(rack.get("name")), {"unracked_devices": sorted(mounted)})
    return {"id": rack_id, "unracked": len(mounted)}


@workflow(name="docs_save_rack_device", description="Create, edit, place or move rack equipment, rejecting unit conflicts.", category="Bifrost Docs")
async def docs_save_rack_device(organization_id: str, values: dict[str, Any], device_id: str | None = None) -> dict[str, Any]:
    org = await _require_editor(organization_id)
    # Read once to learn which locks the change needs, then again under them.
    known = await _get(DEVICES_TABLE, org, device_id, "device") if device_id else None
    planned = racks.clean_device(known, values)
    source = (known or {}).get("rack_id")
    async with _locked(org, ("rack", source), ("rack", planned["rack_id"]), ("rack-device", device_id), ("rack-asset", planned["asset_id"])):
        before = await _get(DEVICES_TABLE, org, device_id, "device") if device_id else None
        device = racks.clean_device(before, values)
        if ((before or {}).get("rack_id"), device["rack_id"], device["asset_id"]) != (source, planned["rack_id"], planned["asset_id"]):
            raise UserError("This device was moved while you were editing it. Refresh and try again.")
        if device["rack_id"]:
            rack = await _get(RACKS_TABLE, org, device["rack_id"], "rack")
            others = await _rows(DEVICES_TABLE, org, rack_id=device["rack_id"])
            racks.check_fit(rack, device, [other for key, other in others.items() if key != device_id])
        if device["asset_id"] and device["asset_id"] != (before or {}).get("asset_id"):
            await _check_asset(org, device["asset_id"], device_id)
        if before and device["ports"] != before.get("ports"):
            for cable in (await _cables(org, str(device_id))).values():
                for end in ("a", "b"):
                    port = cable[f"{end}_port"]
                    if cable[f"{end}_device_id"] == device_id and racks.port_kind(device, port) != racks.port_kind(before, port):
                        raise UserError(f"Disconnect port {port} before changing or removing it")
        moved = {}
        if before and (before.get("rack_id"), before.get("position_u"), before.get("face")) != (device["rack_id"], device["position_u"], device["face"]):
            moved = {"from": {key: before.get(key) for key in ("rack_id", "position_u", "face")},
                     "to": {key: device[key] for key in ("rack_id", "position_u", "face")}}
        saved = await _store(DEVICES_TABLE, org, device_id, before, device, "rack_device", device["name"], moved)
    return {"id": saved, "organization_id": org}


async def _check_asset(org: str, asset_id: str, device_id: str | None) -> None:
    asset = await _get(assets.ASSETS_TABLE, org, asset_id, "asset")
    await docs_access.require_type(org, "flexible-assets", str(asset.get("flexible_asset_type_id") or ""))
    await docs_access.require_unrestricted_or_admin(asset, "This asset")
    if set(await _rows(DEVICES_TABLE, org, asset_id=asset_id)) - {device_id}:
        raise UserError("This asset is already linked to another rack device")


@workflow(name="docs_delete_rack_device", description="Delete rack equipment together with the cables connected to it.", category="Bifrost Docs")
async def docs_delete_rack_device(organization_id: str, device_id: str) -> dict[str, Any]:
    org = await _require_editor(organization_id)
    device_id = _id(device_id, "device")
    async with _locked(org, ("rack-device", device_id)):
        device = await _get(DEVICES_TABLE, org, device_id, "device")
        cables = await _cables(org, device_id)
        for cable_id in sorted(cables):
            await tables.delete_document(CABLES_TABLE, cable_id, scope=org)
        await tables.delete_document(DEVICES_TABLE, device_id, scope=org)
        await _audit(org, "deleted", "rack_device", device_id, str(device.get("name")), {"deleted_cables": sorted(cables)})
    return {"id": device_id, "deleted_cables": len(cables)}


@workflow(name="docs_save_rack_cable", description="Connect two device ports, or edit a cable, allowing one cable per port.", category="Bifrost Docs")
async def docs_save_rack_cable(organization_id: str, values: dict[str, Any], cable_id: str | None = None) -> dict[str, Any]:
    org = await _require_editor(organization_id)
    known = await _get(CABLES_TABLE, org, cable_id, "cable") if cable_id else None
    planned = racks.clean_cable(known, values)
    # Deleting a device deletes its cables, so a cable being moved off it holds that device too.
    devices = {row[end] for row in (known or {}, planned) for end in ("a_device_id", "b_device_id") if end in row}
    async with _locked(org, ("rack-cable", cable_id), *(("rack-device", device_id) for device_id in devices)):
        before = await _get(CABLES_TABLE, org, cable_id, "cable") if cable_id else None
        cable = racks.clean_cable(before, values)
        if any(cable[end] != planned[end] or (before or {}).get(end) != (known or {}).get(end) for end in racks.CABLE_ENDS):
            raise UserError("This cable was moved while you were editing it. Refresh and try again.")
        ends = {}
        for end in ("a", "b"):
            device_id, port = cable[f"{end}_device_id"], cable[f"{end}_port"]
            device = await _get(DEVICES_TABLE, org, device_id, "device")
            kind = racks.port_kind(device, port)
            if kind is None:
                raise UserError(f"{device['name']} has no port named {port}")
            for other_id, other in (await _cables(org, device_id)).items():
                if other_id != cable_id and (device_id, port) in ((other["a_device_id"], other["a_port"]), (other["b_device_id"], other["b_port"])):
                    raise UserError(f"Port {port} on {device['name']} is already connected")
            ends[end] = (device["name"], port, kind)
        racks.check_cable_kinds(cable["kind"], ends["a"][2], ends["b"][2])
        name = cable["label"] or " to ".join(f"{device} {port}" for device, port, _ in ends.values())
        saved = await _store(CABLES_TABLE, org, cable_id, before, cable, "rack_cable", name)
    return {"id": saved, "organization_id": org}


@workflow(name="docs_delete_rack_cable", description="Disconnect and delete one cable.", category="Bifrost Docs")
async def docs_delete_rack_cable(organization_id: str, cable_id: str) -> dict[str, Any]:
    org = await _require_editor(organization_id)
    cable_id = _id(cable_id, "cable")
    async with _locked(org, ("rack-cable", cable_id)):
        cable = await _get(CABLES_TABLE, org, cable_id, "cable")
        await tables.delete_document(CABLES_TABLE, cable_id, scope=org)
        await _audit(org, "deleted", "rack_cable", cable_id, str(cable.get("label") or "cable"),
                     {end: cable.get(end) for end in racks.CABLE_ENDS})
    return {"id": cable_id}


async def _require_library_editor() -> str:
    """Hardware types are shared by every organization, so customers cannot change them."""
    if not docs_access.caller_is_provider(context):
        raise UserError("Only provider staff can change the shared hardware library")
    await docs_access.require_editor("Changing the hardware library")
    types, _ = await docs_access.staff_scope()
    if not docs_access.type_allowed(types, TYPE_KEY):
        raise UserError("Your access does not include this kind of record")
    return str(getattr(context, "org_id", "") or "")


@workflow(name="docs_save_rack_device_type", description="Create or edit a shared hardware type. Existing devices keep their own values.", category="Bifrost Docs")
async def docs_save_rack_device_type(values: dict[str, Any], device_type_id: str | None = None) -> dict[str, Any]:
    org = await _require_library_editor()
    before = None
    if device_type_id:
        row = await tables.get(TYPES_TABLE, _id(device_type_id, "hardware type"))
        if row is None:
            raise UserError("That hardware type no longer exists")
        before = row.data
    hardware = racks.clean_device_type(before, values)
    type_id = device_type_id or str(uuid.uuid4())
    await tables.upsert(TYPES_TABLE, type_id, hardware)
    await _audit(org, "updated" if before else "created", "rack_device_type", type_id, hardware["name"],
                 {"fields": _changed(before or {}, hardware)})
    return {"id": type_id}


@workflow(name="docs_delete_rack_device_type", description="Delete a shared hardware type. Existing devices are unchanged.", category="Bifrost Docs")
async def docs_delete_rack_device_type(device_type_id: str) -> dict[str, Any]:
    org = await _require_library_editor()
    type_id = _id(device_type_id, "hardware type")
    row = await tables.get(TYPES_TABLE, type_id)
    if row is None:
        raise UserError("That hardware type no longer exists")
    await tables.delete_document(TYPES_TABLE, type_id)
    await _audit(org, "deleted", "rack_device_type", type_id, str(row.data.get("name")))
    return {"id": type_id}
