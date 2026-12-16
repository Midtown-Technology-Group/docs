"""Shared custom asset-type administration and legacy IT Glue consolidation."""

from __future__ import annotations

import asyncio
import hashlib
import json
import math
import re
import uuid
from datetime import datetime, timezone
from typing import Any

from bifrost import UserError, context, tables, workflow

from modules import assets, docs_access
from modules import record_journal as journal
from modules.migration_core import shared_asset_type_id, stable_id
from modules.record_references import TARGETS

TYPES_TABLE = "docs-flexible-asset-types"
ASSETS_TABLE = assets.ASSETS_TABLE
GRANTS_TABLE = "docs-type-grants"
STAFF_TABLE = "docs-staff-access"
MAP_TABLE = "docs-source-map"
AUDIT_TABLE = "docs-audit-events"
_PAGE = 1000
_CONCURRENCY = 10
_MAX_PORTABLE_BYTES = 1024 * 1024
_MAX_FIELDS = 250
_MAX_NAME = 240
_MAX_ICON = 100
_MAX_FIELD_NAME = 240
_MAX_FIELD_KEY = 128
_MAX_OPTION = 500
_MAX_DEFAULT = 2_000
_NATIVE_FIELD_TYPES = frozenset({"text", "textbox", "richtext", "number", "date", "checkbox", "select", "header", "url", "tag", "upload", "relationship"})
_PORTABLE_FIELD_KEYS = frozenset({"key", "name", "type", "required", "show_in_list", "default_value", "options"})
_KEY = re.compile(r"^[A-Za-z0-9_-]+$")


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _data(row: Any) -> dict[str, Any]:
    data = getattr(row, "data", None)
    return dict(data) if isinstance(data, dict) else {}


async def _all(table: str, where: dict[str, Any] | None = None) -> list[Any]:
    rows: list[Any] = []
    cursor = ""
    while True:
        page = await tables.query(table, where=where or None, after_document_id=cursor, limit=_PAGE, skip_count=True)
        batch = list(page.documents or [])
        rows.extend(batch)
        if len(batch) < _PAGE:
            return rows
        cursor = str(batch[-1].id)


async def _gather(jobs: list[Any]) -> None:
    for start in range(0, len(jobs), _CONCURRENCY):
        await asyncio.gather(*jobs[start:start + _CONCURRENCY])


def _text(value: Any, label: str, maximum: int, *, required: bool = True) -> str:
    if not isinstance(value, str):
        raise UserError(f"{label} must be text")
    normalized = value.strip()
    if required and not normalized:
        raise UserError(f"{label} is required")
    if len(normalized) > maximum:
        raise UserError(f"{label} must be at most {maximum} characters")
    return normalized


def _portable_values(values: Any, *, importing: bool = False) -> dict[str, Any]:
    """Validate the stable native definition accepted by create and import."""
    if not isinstance(values, dict) or set(values) != {"name", "icon", "active", "fields"}:
        raise UserError("values must contain only name, icon, active, and fields")
    try:
        if len(json.dumps(values, separators=(",", ":"), ensure_ascii=False).encode("utf-8")) > _MAX_PORTABLE_BYTES:
            raise UserError("Asset type definition must be at most 1 MiB")
    except (TypeError, ValueError):
        raise UserError("Asset type definition must contain JSON values") from None
    name = _text(values["name"], "Type name", _MAX_NAME)
    icon = _text(values["icon"], "Icon", _MAX_ICON, required=False)
    if not isinstance(values["active"], bool):
        raise UserError("active must be true or false")
    raw_fields = values["fields"]
    if not isinstance(raw_fields, list):
        raise UserError("fields must be a list")
    if len(raw_fields) > _MAX_FIELDS:
        raise UserError(f"fields must contain at most {_MAX_FIELDS} definitions")
    fields: list[dict[str, Any]] = []
    seen_keys: set[str] = set()
    for position, raw_field in enumerate(raw_fields, start=1):
        label = f"fields[{position}]"
        if not isinstance(raw_field, dict) or set(raw_field) != _PORTABLE_FIELD_KEYS:
            raise UserError(f"{label} must contain only portable field properties")
        key = _text(raw_field["key"], f"{label}.key", _MAX_FIELD_KEY)
        if not _KEY.fullmatch(key):
            raise UserError(f"{label}.key may contain only letters, numbers, hyphens, and underscores")
        normalized_key = key.casefold()
        if normalized_key in seen_keys:
            raise UserError(f"{label}.key duplicates another field key")
        seen_keys.add(normalized_key)
        field_name = _text(raw_field["name"], f"{label}.name", _MAX_FIELD_NAME)
        field_type = raw_field["type"]
        if not isinstance(field_type, str) or field_type not in _NATIVE_FIELD_TYPES:
            raise UserError(f"{label}.type is not a supported native field type")
        if not isinstance(raw_field["required"], bool) or not isinstance(raw_field["show_in_list"], bool):
            raise UserError(f"{label}.required and {label}.show_in_list must be true or false")
        default = raw_field["default_value"]
        if default is not None and not isinstance(default, str):
            raise UserError(f"{label}.default_value must be text or null")
        if isinstance(default, str) and len(default) > _MAX_DEFAULT:
            raise UserError(f"{label}.default_value must be at most {_MAX_DEFAULT} characters")
        options = raw_field["options"]
        if field_type == "relationship":
            if not isinstance(options, list) or len(options) != 1 or not isinstance(options[0], str):
                raise UserError(f"{label} needs one relationship target")
            target = options[0]
            if target not in TARGETS and (importing or not re.fullmatch(r"flexible-assets:[a-zA-Z0-9_-]{1,128}", target)):
                raise UserError(f"{label} has an invalid relationship target")
            safe_options = options
        elif field_type == "select":
            if not isinstance(options, list) or not options:
                raise UserError(f"{label}.options must contain one or more choices for a select field")
            safe_options: list[str] = []
            seen_options: set[str] = set()
            for option_position, option in enumerate(options, start=1):
                option_label = f"{label}.options[{option_position}]"
                cleaned = _text(option, option_label, _MAX_OPTION)
                if cleaned.casefold() in seen_options:
                    raise UserError(f"{option_label} duplicates another dropdown choice")
                seen_options.add(cleaned.casefold())
                safe_options.append(cleaned)
            if default is not None and default not in safe_options:
                raise UserError(f"{label}.default_value must be one of its dropdown choices")
        else:
            if options is not None:
                raise UserError(f"{label}.options is allowed only for select fields")
            safe_options = None
        if field_type in {"header", "upload", "relationship", "richtext"} and default is not None:
            raise UserError(f"{label}.default_value is not supported for {field_type} fields")
        if field_type == "checkbox" and default is not None and default.casefold() not in {"true", "false"}:
            raise UserError(f"{label}.default_value must be true, false, or null for a checkbox field")
        if field_type == "number" and default is not None:
            try:
                if not math.isfinite(float(default)):
                    raise ValueError
            except ValueError:
                raise UserError(f"{label}.default_value must be a finite number or null") from None
        fields.append({
            "key": key, "name": field_name, "type": field_type,
            "required": raw_field["required"], "show_in_list": raw_field["show_in_list"],
            "default_value": default, "options": safe_options,
        })
    return {"name": name, "icon": icon, "active": values["active"], "fields": fields}


def _active_only(values: Any) -> dict[str, bool]:
    if not isinstance(values, dict) or set(values) != {"active"} or not isinstance(values["active"], bool):
        raise UserError("values must contain only active=true or active=false")
    return {"active": values["active"]}


def _type_id(value: Any) -> str:
    return _text(value, "type_id", 200)


def _request_id(value: Any) -> str | None:
    if value is None:
        return None
    return _text(value, "request_id", 200)


def _intent(values: Any) -> str:
    """A non-reversible comparison token for retry safety; never persist definitions."""
    try:
        encoded = json.dumps(values, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    except (TypeError, ValueError):
        raise UserError("values must contain JSON values") from None
    return hashlib.sha256(encoded).hexdigest()


def _same_name(left: Any, right: str) -> bool:
    return isinstance(left, str) and left.strip().casefold() == right.casefold()


async def _check_name_available(name: str, *, excluding: str | None = None) -> None:
    for row in await _all(TYPES_TABLE):
        if str(getattr(row, "id", "")) != excluding and _same_name(_data(row).get("name"), name):
            raise UserError("An active or inactive asset type with this name already exists")


def _actor() -> tuple[str, str | None]:
    actor = str(getattr(context, "original_user_id", None) or getattr(context, "user_id", None) or "workflow")
    actor_name = getattr(context, "original_user_name", None)
    if not actor_name and not getattr(context, "original_user_id", None):
        actor_name = getattr(context, "name", None) or getattr(context, "email", None)
    return actor, str(actor_name) if actor_name else None


def _audit(operation: str, type_id: str, source_system: str, field_count: int, active: bool) -> dict[str, Any]:
    actor, actor_name = _actor()
    verb = {"create": "created", "import": "imported", "update": "updated", "delete": "deleted"}[operation]
    return {
        "organization_id": str(getattr(context, "org_id", "") or ""),
        "event_type": f"asset_type.{verb}", "entity_type": "flexible_asset_type", "entity_id": type_id,
        "summary": f"asset type {verb}", "actor": actor, "actor_name": actor_name, "occurred_at": _now(),
        # Definitions can contain customer-specific defaults and choices. Keep them out of the audit trail.
        "metadata": {"action": operation, "source_system": source_system, "field_count": field_count, "active": active},
    }


def _pending_id(org: str, type_id: str) -> str:
    return journal.key("pending", org, "asset-type", type_id)


async def _pending(org: str, type_id: str) -> dict[str, Any]:
    row = await journal.tables.get(journal.JOURNAL, _pending_id(org, type_id), scope=org)
    data = _data(row)
    payload = data.get("payload")
    return dict(payload) if isinstance(payload, dict) else {}


async def _finish_pending(org: str, type_id: str, operation: dict[str, Any]) -> bool:
    """Complete the durable audit after a mutation, or discard an uncommitted intent."""
    action = operation.get("action")
    token = operation.get("token")
    previous = operation.get("previous")
    row = await tables.get(TYPES_TABLE, type_id)
    current = _data(row)
    committed = row is None if action == "delete" else current.get("docs_write_id") == token
    if committed:
        await tables.upsert(AUDIT_TABLE, journal.key("asset-type-audit", str(token)), operation["audit"], scope=org)
        await journal.tables.delete_document(journal.JOURNAL, _pending_id(org, type_id), scope=org)
        return True
    if action in {"create", "import"} and row is None:
        # The intent was journaled but the insert was never committed, so a retry
        # may safely re-check the shared library and perform it.
        await journal.tables.delete_document(journal.JOURNAL, _pending_id(org, type_id), scope=org)
        return False
    if row is not None and current.get("docs_write_id") == previous:
        await journal.tables.delete_document(journal.JOURNAL, _pending_id(org, type_id), scope=org)
        return False
    raise UserError("An interrupted asset type change needs review before it can be retried")


async def _begin_pending(org: str, type_id: str, action: str, before: dict[str, Any], audit: dict[str, Any], intent: str) -> dict[str, Any]:
    operation = {"action": action, "token": str(uuid.uuid4()), "previous": before.get("docs_write_id"), "audit": audit, "intent": intent}
    await journal.tables.insert(
        journal.JOURNAL,
        {"purpose": "pending", "organization_id": org, "kind": "asset-type", "record_id": type_id,
         "created_at": _now(), "payload": operation},
        id=_pending_id(org, type_id), scope=org,
    )
    return operation


@workflow(
    name="docs_manage_asset_type",
    description="Create, import, update, or delete one shared custom asset type with an audit event.",
    category="Bifrost Docs",
)
async def docs_manage_asset_type(
    action: str, type_id: str | None = None, values: dict[str, Any] | None = None, request_id: str | None = None,
) -> dict[str, str]:
    """Mutate one shared definition without remapping individual assets or grants."""
    await docs_access.require_provider_admin("Managing custom asset types", context)
    await assets.require_ready()
    if not isinstance(action, str) or action not in {"create", "import", "update", "delete"}:
        raise UserError("action must be create, import, update, or delete")
    org = str(getattr(context, "org_id", "") or "").strip()
    if not org:
        raise UserError("A provider organization is required")
    requested = _request_id(request_id)
    if action in {"create", "import"}:
        if type_id is not None:
            raise UserError("type_id is not accepted when creating or importing an asset type")
        row_id = journal.key("asset-type", action, _actor()[0], requested) if requested else str(uuid.uuid4())
    else:
        row_id = _type_id(type_id)
        if request_id is not None:
            raise UserError("request_id is accepted only when creating or importing an asset type")
        if action == "delete" and values is not None:
            raise UserError("values is not accepted when deleting an asset type")
    intent = _intent(values)

    async with journal.exclusive(org, "asset-type", row_id):
        pending = await _pending(org, row_id)
        if pending:
            if pending.get("action") != action:
                raise UserError("Another asset type change is still being completed")
            if pending.get("intent") != intent:
                raise UserError("This request differs from the pending asset type change. Refresh before trying again.")
            if await _finish_pending(org, row_id, pending):
                return {"type_id": row_id}

        if action in {"create", "import"}:
            payload = _portable_values(values, importing=action == "import")
            existing = await tables.get(TYPES_TABLE, row_id)
            if existing is not None:
                raise UserError("This creation request already completed. Refresh before creating another asset type.")
            # Different native IDs can otherwise race through the library-wide
            # name check. Keep the check and its insert in one name-scoped lock.
            async with journal.exclusive(org, "asset-type-name", payload["name"].casefold()):
                await _check_name_available(payload["name"])
                source_system = "bifrost"
                audit = _audit(action, row_id, source_system, len(payload["fields"]), payload["active"])
                operation = await _begin_pending(org, row_id, action, {}, audit, intent)
                await tables.insert(TYPES_TABLE, {
                    "organization_id": None, "source_system": source_system, "source_id": row_id,
                    **payload, "docs_write_id": operation["token"],
                }, id=row_id)
        else:
            row = await tables.get(TYPES_TABLE, row_id)
            if row is None:
                raise UserError("Asset type not found")
            before = _data(row)
            if action == "delete":
                referenced = await tables.query(ASSETS_TABLE, where={"flexible_asset_type_id": row_id, **assets.asset_where("flexible-assets")}, limit=1, skip_count=True)
                if list(getattr(referenced, "documents", None) or []):
                    raise UserError("This type has assets. Set it inactive to preserve their field definitions.")
                patch: dict[str, Any] = {}
            elif values is not None and set(values) == {"active"}:
                patch = _active_only(values)
            elif str(before.get("source_system") or "") == "itglue":
                # The editor carries protected and unsupported IT Glue field objects through unchanged.
                if not isinstance(values, dict) or set(values) != {"name", "icon", "active", "fields"}:
                    raise UserError("values must contain only name, icon, active, and fields")
                if not isinstance(values["fields"], list):
                    raise UserError("fields must be a list")
                patch = {"name": _text(values["name"], "Type name", _MAX_NAME),
                         "icon": _text(values["icon"], "Icon", _MAX_ICON, required=False),
                         "active": values["active"], "fields": values["fields"]}
                if not isinstance(patch["active"], bool):
                    raise UserError("active must be true or false")
                await _check_name_available(patch["name"], excluding=row_id)
            else:
                patch = _portable_values(values)
                await _check_name_available(patch["name"], excluding=row_id)
            source_system = str(before.get("source_system") or "unknown")
            current_fields = patch.get("fields", before.get("fields"))
            field_count = len(current_fields) if isinstance(current_fields, list) else 0
            active = bool(patch.get("active", before.get("active", True)))
            audit = _audit(action, row_id, source_system, field_count, active)
            operation = await _begin_pending(org, row_id, action, before, audit, intent)
            if action == "delete":
                await tables.delete_document(TYPES_TABLE, row_id)
            else:
                await tables.update(TYPES_TABLE, row_id, {**patch, "docs_write_id": operation["token"]})
        await _finish_pending(org, row_id, operation)
        return {"type_id": row_id}


def plan_type_consolidation(type_rows: list[tuple[str, dict[str, Any]]], provider_org_id: str) -> tuple[dict[str, dict[str, Any]], dict[str, str]]:
    """Shared rows to write (by shared id) and the old-copy -> shared id map.

    The provider's copy is the template when present; every copy is identical today.
    Native (non IT Glue) rows and rows already shared are left alone.
    """
    groups: dict[str, list[tuple[str, dict[str, Any]]]] = {}
    for row_id, data in type_rows:
        source_id = str(data.get("source_id") or "").strip()
        if data.get("source_system") != "itglue" or not source_id:
            continue
        groups.setdefault(source_id, []).append((row_id, data))
    shared: dict[str, dict[str, Any]] = {}
    remap: dict[str, str] = {}
    for source_id, members in groups.items():
        target = shared_asset_type_id(source_id)
        template = next((data for _, data in members if data.get("organization_id") == provider_org_id), members[0][1])
        shared[target] = {**template, "organization_id": None}
        for row_id, _ in members:
            if row_id != target:
                remap[row_id] = target
    return shared, remap


@workflow(
    name="docs_consolidate_asset_types",
    description="Merge the per-organization copies of each IT Glue asset type into one shared row and repoint assets and grants.",
    category="Bifrost Docs",
)
async def docs_consolidate_asset_types(dry_run: bool = True, delete_copies: bool = False) -> dict[str, Any]:
    await assets.require_ready()
    if not docs_access.caller_is_provider(context):
        raise UserError("Only provider Docs administrators can consolidate asset types")
    provider = str(getattr(context, "org_id", "") or "")
    type_rows = [(str(row.id), _data(row)) for row in await _all(TYPES_TABLE)]
    shared, remap = plan_type_consolidation(type_rows, provider)
    old_ids = set(remap)

    asset_rows = [row for row in await _all(ASSETS_TABLE, {})
                  if str(_data(row).get("flexible_asset_type_id") or "") in old_ids]

    grant_writes: dict[str, dict[str, Any]] = {}
    grant_deletes: set[str] = set()
    for row in await _all(GRANTS_TABLE):
        data = _data(row)
        old = str(data.get("type_key") or "")
        if old not in remap:
            continue
        new = remap[old]
        org = str(data.get("organization_id") or "")
        kind = str(data.get("principal_kind") or "")
        principal = str(data.get("principal_id") or "")
        row_id = str(row.id)
        if row_id == stable_id(org, "type-grant", f"{kind}:{principal}:{old}"):
            new_id = stable_id(org, "type-grant", f"{kind}:{principal}:{new}")
        elif row_id == stable_id(org, "type-grant-default", old):
            new_id = stable_id(org, "type-grant-default", new)
        else:
            new_id = row_id
        grant_writes[new_id] = {**data, "type_key": new}
        if new_id != row_id:
            grant_deletes.add(row_id)
    grant_deletes -= set(grant_writes)

    staff_writes: dict[str, dict[str, Any]] = {}
    staff_deletes: set[str] = set()
    for row in await _all(STAFF_TABLE, {"kind": "type"}):
        data = _data(row)
        old = str(data.get("value") or "")
        if old not in remap:
            continue
        new = remap[old]
        new_id = stable_id(str(data.get("organization_id") or ""), "staff-access", f"{data.get('user_id')}:type:{new}")
        staff_writes[new_id] = {**data, "value": new}
        if new_id != str(row.id):
            staff_deletes.add(str(row.id))
    staff_deletes -= set(staff_writes)

    maps = [row for row in await _all(MAP_TABLE, {"resource_type": "flexible_asset_types"})
            if str(_data(row).get("destination_id") or "") in old_ids]

    stats = {
        "dry_run": dry_run, "type_rows": len(type_rows), "shared_types": len(shared), "copies": len(remap),
        "assets_repointed": len(asset_rows), "grants_written": len(grant_writes), "grants_removed": len(grant_deletes),
        "staff_written": len(staff_writes), "staff_removed": len(staff_deletes), "maps_repointed": len(maps),
        "copies_deleted": 0,
    }
    if dry_run:
        return stats

    await _gather([tables.upsert(TYPES_TABLE, type_id, data) for type_id, data in shared.items()])
    await _gather([tables.update(ASSETS_TABLE, str(row.id), {"flexible_asset_type_id": remap[str(_data(row)["flexible_asset_type_id"])]}) for row in asset_rows])
    await _gather([tables.upsert(GRANTS_TABLE, row_id, data) for row_id, data in grant_writes.items()])
    await _gather([tables.delete_document(GRANTS_TABLE, row_id) for row_id in grant_deletes])
    await _gather([tables.upsert(STAFF_TABLE, row_id, data) for row_id, data in staff_writes.items()])
    await _gather([tables.delete_document(STAFF_TABLE, row_id) for row_id in staff_deletes])
    await _gather([tables.update(MAP_TABLE, str(row.id), {"destination_id": remap[str(_data(row)["destination_id"])]}) for row in maps])
    if delete_copies:
        await _gather([tables.delete_document(TYPES_TABLE, row_id) for row_id in remap])
        stats["copies_deleted"] = len(remap)
    return stats
