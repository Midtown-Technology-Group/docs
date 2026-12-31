"""Guarded configuration and custom asset writes shared by the app and integrations."""
from __future__ import annotations

import asyncio
import json
import logging
import math
import re
from collections import Counter, defaultdict
from datetime import datetime, timezone
from ipaddress import ip_address
from typing import Any

from bifrost import UserError, workflow

from modules.record_tables import tables
from functions.catalog import docs_list_organizations
from modules import assets, docs_access, record_journal as journal, revisions
from modules.asset_traits import compatible_traits, validate_asset

KINDS = assets.KINDS
SOURCE_LINKS = "docs-asset-source-links"
PROTECTED_CARD_LABEL = re.compile(
    r"password|passphrase|secret|token|credential|api[ _-]?key|totp|private[ _-]?key|pre[ _-]?shared[ _-]?key",
    re.I,
)
DATES = {"installed_at", "purchased_at", "warranty_expires_at"}


def _text(value: Any, field: str, limit: int = 255) -> str:
    if not isinstance(value, str) or not value.strip() or len(value) > limit or not value.isprintable():
        raise UserError(f"Invalid {field}")
    return value.strip()


def _source(value: str) -> str:
    source = _text(value, "source_system", 64).lower()
    if not re.fullmatch(r"[a-z][a-z0-9_-]*", source) or source.replace("-", "").replace("_", "") in {
        "bifrost", "itglue", "native", "manual", "docs",
    }:
        raise UserError("Use a non-reserved integration source")
    return source


async def _organization(value: str) -> str:
    org = _text(value, "organization_id")
    choices = (await docs_list_organizations())["organizations"]
    if not any(item["id"] == org for item in choices):
        raise UserError("Organization unavailable")
    return org


def _date(value: Any, field: str) -> str:
    try:
        parsed = datetime.fromisoformat(_text(value, field))
    except ValueError:
        raise UserError(f"{field} must be an ISO date or timestamp") from None
    return parsed.replace(tzinfo=parsed.tzinfo or timezone.utc).astimezone(timezone.utc).isoformat()


def _card(value: Any, source: str) -> dict | None:
    """Accept only display data. The workflow supplies the identity and timestamp."""
    if value is None:
        return None
    if not isinstance(value, dict) or set(value) - {"title", "icon", "fields"}:
        raise UserError("Supply a card with fields and optional title and icon")
    title = _text(value.get("title", source), "card title", 80)
    icon = _text(value.get("icon", "Activity"), "card icon", 48)
    if not re.fullmatch(r"[A-Za-z][A-Za-z0-9 _-]*", icon):
        raise UserError("Use an asset icon name for the card")
    fields = value.get("fields")
    if not isinstance(fields, dict) or not 1 <= len(fields) <= 32:
        raise UserError("Supply 1 to 32 card fields")
    normalized = {}
    labels = set()
    for key, raw in fields.items():
        key = _text(key, "card field key", 80)
        label = key
        if isinstance(raw, dict):
            if set(raw) != {"display", "value"}:
                raise UserError("Supply display and value for a named card field")
            label = _text(raw["display"], "card field label", 80)
            raw = raw["value"]
        if key in normalized or label in labels or PROTECTED_CARD_LABEL.search(key) or PROTECTED_CARD_LABEL.search(label):
            raise UserError("Duplicate or protected card field")
        labels.add(label)
        if isinstance(raw, bool):
            raw = "Yes" if raw else "No"
        elif isinstance(raw, int) or (isinstance(raw, float) and math.isfinite(raw)):
            raw = str(raw)
        normalized[key] = {"display": label, "value": _text(raw, "card field value", 1024)}
    return {"title": title, "icon": icon, "fields": normalized}


def _card_patch(before: dict, source: str, card: dict | None, *, reset: bool) -> dict:
    """Replace just this source's display data under the asset write lock."""
    original = dict(before.get("integration_cards") or {})
    legacy = before.get("integration_card")
    if legacy and before.get("source_system"):
        original.setdefault(before["source_system"], legacy)
    cards = {} if reset else original.copy()
    if card is None:
        cards.pop(source, None)
    else:
        previous = cards.get(source, {})
        if card != {k: v for k, v in previous.items() if k != "updated_at"}:
            cards[source] = {**card, "updated_at": revisions._now()}
    if cards == original and not legacy:
        return {}
    lines = []
    for key, current in sorted(cards.items()):
        lines.extend([key, current["title"]])
        for field_key, field in current["fields"].items():
            if isinstance(field, str):  # First-generation cards used plain labels.
                lines.append(f"{field_key}: {field}")
            else:
                label = field["display"]
                prefix = label if field_key == label else f"{field_key} · {label}"
                lines.append(f"{prefix}: {field['value']}")
    search = "\n".join(lines)
    if len(search.encode()) > 256_000:
        raise UserError("Integration cards on this asset exceed 256 KB")
    patch = {"integration_cards": cards or None, "integration_card_search": search or None}
    if legacy:
        patch["integration_card"] = None
    return patch


def _interfaces(value: Any) -> list:
    if not isinstance(value, list) or not all(isinstance(item, dict) for item in value):
        raise UserError("interfaces must be a list of objects")
    try:
        raw = json.dumps(value, allow_nan=False, sort_keys=True)
    except (TypeError, ValueError):
        raise UserError("Invalid interface data") from None
    if len(raw) > 100_000 or re.search(r'"[^"]*(?:password|secret|token|credential|api[_-]?key|totp|private[_-]?key)[^"]*":', raw, re.I):
        raise UserError("Interface data is too large or contains protected fields")
    return sorted(value, key=lambda item: json.dumps(item, sort_keys=True))


async def _clean(kind: str, org: str, existing: dict, values: dict, *, restore: bool = False) -> dict:
    if kind == "configurations":
        changes = _clean_configuration(existing, values, restore=restore)
        if not existing:
            changes["flexible_asset_type_id"] = assets.CONFIGURATION_TYPE_ID
        return await validate_asset(org, existing, changes, restore=restore, validated_interfaces=True)
    if not isinstance(values, dict) or not values or set(values) - set(revisions.tracked(kind)[1]):
        raise UserError("Missing values or fields that cannot be edited")
    changes = dict(values)
    if not existing or "name" in changes:
        changes["name"] = _text(changes.get("name"), "name", 1000)
    if "is_enabled" in changes and not isinstance(changes["is_enabled"], bool):
        raise UserError("is_enabled must be true or false")
    return await validate_asset(org, existing, changes, restore=restore)


def _clean_configuration(existing: dict, values: dict, *, restore: bool) -> dict:
    """Accept the legacy configuration payload while persisting only traits."""
    if "restricted" in values:
        raise UserError("Missing values or fields that cannot be edited")
    changes = assets.asset_fields("configurations", values)
    if not changes or set(changes) - {"name", "traits", "is_enabled", "flexible_asset_type_id", "restricted"}:
        raise UserError("Missing values or fields that cannot be edited")
    if "name" in changes:
        changes["name"] = _text(changes["name"], "name", 1000)
    elif not existing:
        changes["name"] = _text(None, "name", 1000)
    if "is_enabled" in changes and not isinstance(changes["is_enabled"], bool):
        raise UserError("is_enabled must be true or false")
    incoming = changes.pop("traits", {})
    if not isinstance(incoming, dict):
        raise UserError("Invalid configuration traits")
    traits = {}
    for field, value in incoming.items():
        if field not in assets.CONFIGURATION_FIELDS:
            raise UserError("Missing values or fields that cannot be edited")
        if value is None:
            traits[field] = None
        elif field in DATES:
            traits[field] = _date(value, field)
        elif field == "interfaces":
            traits[field] = _interfaces(value)
        elif field == "primary_ip":
            try:
                traits[field] = str(ip_address(str(value).strip()))
            except ValueError:
                raise UserError("Invalid primary IP address") from None
        elif not isinstance(value, str) or len(value) > 100_000:
            raise UserError(f"Invalid text for {field}")
        else:
            traits[field] = value
    if incoming or restore:
        changes["traits"] = traits
    changes.pop("flexible_asset_type_id", None)
    changes.pop("restricted", None)
    return changes


async def _write(kind: str, org: str, record_id: str, values: dict, *, action: str = "edit",
                 identity: dict | None = None) -> dict:
    table = revisions.tracked(kind)[0]
    source = identity["source_system"] if identity else "bifrost"
    if "flexible_asset_type_id" in values:
        _text(values["flexible_asset_type_id"], "asset type")

    async def prepare():
        row = await tables.get(table, record_id, scope=org)
        before = row.data if row and assets.matches_kind(kind, row.data) else {}
        if row:
            if before.get("organization_id") != org or (identity and any(before.get(k) != v for k, v in identity.items())):
                raise UserError("Record identity conflict")
            if identity and before.get("archived"):
                raise UserError("Record unavailable")
            await docs_access.require_type(org, kind, before.get("flexible_asset_type_id"))
            await docs_access.require_unrestricted_or_admin(before, "This record")
        elif not identity:
            raise UserError("Record not found")
        else:
            await docs_access.require_type(
                org, kind,
                assets.CONFIGURATION_TYPE_ID if kind == "configurations" else values.get("flexible_asset_type_id"),
            )
        requested = values
        if action == "restore":
            requested = {key: val for key, val in values.items() if val != before.get(key)}
            if not requested:
                return before, {}, []
        patch = await _clean(kind, org, before, requested, restore=action == "restore")
        if row and identity and revisions.changed_fields(kind, before, {**before, **patch}):
            raise UserError("This creation request already completed. Refresh before editing.")
        return before, patch, revisions.changed_fields(kind, before, {**before, **patch})

    # Identical syncs need no writes at all, including locks.
    before, patch, changed = await prepare()
    if not changed and not await journal.pending(org, kind, record_id):
        return {"record_id": record_id, "outcome": "unchanged", "changed": []}
    async with journal.exclusive(org, kind, record_id):
        before, patch, changed = await prepare()
        pending = await journal.pending(org, kind, record_id)
        if pending:
            if pending["audit"]["organization_id"] != org or pending["audit"]["entity_type"] != kind:
                raise UserError("Retry the interrupted sync before editing this record.")
            await journal.finish(org, kind, record_id, pending, before)
        if not changed:
            return {"record_id": record_id, "outcome": "unchanged", "changed": []}
        if not before:
            action = "create"
            patch.update(identity or {}, organization_id=org, archived=False, restricted=False,
                         source_updated_at=revisions._now())
            patch.setdefault("is_enabled", True)
        await journal.commit(kind, org, record_id, before, patch, changed, action, source)
        return {"record_id": record_id, "outcome": "created" if not before else "updated", "changed": changed}


@workflow(name="docs_create_record", description="Create a native configuration or custom asset with initial history.", category="Bifrost Docs")
async def docs_create_record(kind: str, organization_id: str, request_id: str, values: dict[str, Any]) -> dict[str, Any]:
    await docs_access.require_editor("Creating a record")
    await assets.require_ready()
    if kind not in KINDS or not isinstance(values, dict):
        raise UserError("Expected a configuration or custom asset")
    org = await _organization(organization_id)
    source_id = journal.key("native", org, kind, docs_access._identity()[0], _text(request_id, "request_id"))
    return await _write(kind, org, journal.key("record", source_id), values,
                        identity={"source_system": "bifrost", "source_id": source_id})


async def _lookup(source: str, ids: list[str]) -> dict:
    """Resolve source identities across logical asset kinds, independent of organization."""
    matches = defaultdict(list)
    cursor = None
    while True:
        rows = await tables.query(assets.ASSETS_TABLE,
                                  where={"source_system": source, "source_id": {"in": ids}},
                                  limit=500, after_document_id=cursor, skip_count=True)
        for row in rows.documents:
            data = row.data if isinstance(row.data, dict) else {}
            matches[str(data.get("source_id") or "")].append((str(row.id), data))
        if len(rows.documents) < 500:
            break
        cursor = str(rows.documents[-1].id)
    return matches


async def _linked_targets(source, items, matches):
    """Resolve only unmatched identities, in bulk, keeping legacy matches authoritative."""
    unresolved = {item["source_id"]: item for item in items if not matches.get(item["source_id"])}
    if not unresolved:
        return {}, {}
    keys = [journal.key("external", source, sid) for sid in unresolved]
    links = await tables.query(SOURCE_LINKS, document_ids=keys, limit=len(keys), skip_count=True)
    bindings = {row.data["source_id"]: row.data for row in links.documents}
    targets = {data["record_id"] for data in bindings.values()}
    targets.update(item["record_id"] for item in unresolved.values() if "record_id" in item)
    if not targets:
        return bindings, {}
    rows = await tables.query(assets.ASSETS_TABLE, document_ids=list(targets), limit=len(targets), skip_count=True)
    return bindings, {str(row.id): row.data for row in rows.documents}


async def _bind_source(identity: dict, rid: str, org: str, external_id: str) -> None:
    # The asset lock serializes different external IDs for the same integration.
    # The external lock also serializes a simultaneous ordinary create for this ID.
    async with journal.exclusive(org, "flexible-assets", external_id):
        if await tables.get(assets.ASSETS_TABLE, external_id):
            raise UserError("Record identity conflict")
        binding = {**identity, "record_id": rid, "organization_id": org}
        existing = await tables.get(SOURCE_LINKS, external_id)
        if existing:
            if existing.data != binding:
                raise UserError("Record identity conflict")
            return
        other = await tables.query(SOURCE_LINKS, where={"source_system": identity["source_system"], "record_id": rid},
                                   limit=1, skip_count=True)
        if other.documents:
            raise UserError("This asset already has a different ID for that integration")
        # Reserve before writing. A retry after interruption resolves this same asset.
        await tables.insert(SOURCE_LINKS, binding, id=external_id)


async def _sync_one(source, item, matches, binding, targets, pending_ids, orgs, types):
    source_id = item["source_id"]
    kind, org, values = item["kind"], item["organization_id"], item["values"]
    identity = {"source_system": source, "source_id": source_id}
    external_id = journal.key("external", source, source_id)
    if len(matches) > 1:
        raise UserError("Ambiguous source identity")
    requested_id = item.get("record_id")
    linked = not matches and bool(binding or requested_id)
    rid = matches[0][0] if matches else (binding or {}).get("record_id", requested_id or external_id)
    if requested_id and requested_id != rid:
        raise UserError("Record identity conflict")
    if linked:
        if binding and binding != {**identity, "record_id": rid, "organization_id": org}:
            raise UserError("Record unavailable")
        if not binding and (not item.get("card") or rid == external_id):
            raise UserError("Supply a card when linking an existing asset")
        if rid not in targets:
            raise UserError("Record unavailable")
    initial = targets[rid] if linked else matches[0][1] if matches else {}

    async def authorize(row_kind, data):
        if data.get("organization_id") not in orgs or data.get("archived") or not docs_access.type_allowed(
                types, row_kind, data.get("flexible_asset_type_id")):
            raise UserError("Record unavailable")
        await docs_access.require_unrestricted_or_admin(data, "This record")

    async def prepare(before):
        previous_kind = "flexible-assets" if before else kind
        if before:
            await authorize(previous_kind, before)
        if linked:
            if (before.get("organization_id") != org or before.get("source_system") == source
                    or not assets.matches_kind(kind, before)
                    or values.get("flexible_asset_type_id", before.get("flexible_asset_type_id")) != before.get("flexible_asset_type_id")):
                raise UserError("Record unavailable")
        if kind == "configurations" and before and assets.matches_kind(kind, before):
            previous_kind = kind  # legacy input for the same type
        conversion = previous_kind != kind
        retype = (kind == "flexible-assets" and "flexible_asset_type_id" in values
                  and values["flexible_asset_type_id"] != before.get("flexible_asset_type_id"))
        target_type = values.get("flexible_asset_type_id", before.get("flexible_asset_type_id"))
        if not docs_access.type_allowed(types, kind, target_type):
            raise UserError("Record unavailable")
        if conversion or retype:
            # Validate against the destination schema. Preserve shared properties.
            requested = {k: before[k] for k in ("name", "is_enabled") if before.get(k) is not None}
            requested.update(values)
            if retype and not conversion and before and isinstance(values.get("traits", {}), dict):
                carried = await compatible_traits(before, target_type)
                requested["traits"] = {**carried, **values.get("traits", {})}
            patch = await _clean(kind, org, {}, requested)
        elif values or not before:
            patch = await _clean(kind, org, before, values)
        else:
            patch = {}
        changed = revisions.changed_fields(kind, before, {**before, **patch})
        if conversion:
            changed.append("Asset type")
        moving = bool(before) and before["organization_id"] != org
        if moving:
            changed.append("Organization")
        # A different organization or asset type can have a different audience.
        # Only carry a card across that boundary when the source resupplies it.
        reset = moving or conversion or retype
        if "card" in item or reset:
            card_changes = _card_patch(before, source, item.get("card"), reset=reset)
            if card_changes:
                patch.update(card_changes)
                changed.append(journal.CARD_LABEL)
        return previous_kind, before, patch, changed

    unchanged = {"record_id": rid, "outcome": "unchanged", "changed": []}
    if initial and rid not in pending_ids:
        _, _, _, changes = await prepare(initial)
        if not changes and (not linked or binding):
            return unchanged
    async with journal.exclusive(org, kind, rid):
        # A concurrent sync can change the asset kind while this batch waits.
        row = await tables.get(assets.ASSETS_TABLE, rid)
        current = row.data if row and isinstance(row.data, dict) else {}
        if current:
            if not linked and any(row.data.get(k) != v for k, v in identity.items()):
                raise UserError("Record identity conflict")
            await authorize("flexible-assets", current)
        elif initial:
            raise UserError("Record changed during sync. Retry this record.")
        elif await tables.get(SOURCE_LINKS, external_id):
            raise UserError("Source was linked during sync. Retry this record.")
        pending = await journal.pending(org, kind, rid)
        if pending:
            target = pending["audit"]["entity_type"]
            destination = pending["audit"]["organization_id"]
            if destination not in orgs or pending["revision"]["organization_id"] not in orgs:
                raise UserError("Record unavailable")
            await journal.finish(destination, target, rid, pending, current)
        previous_kind, before, patch, changed = await prepare(current)
        if linked and not binding:
            await _bind_source(identity, rid, org, external_id)
        if not changed:
            return unchanged
        if not before or previous_kind != kind:
            patch.update(identity, archived=False, restricted=before.get("restricted", False))
            patch.setdefault("is_enabled", True)
        if not linked:
            patch.update(organization_id=org, source_updated_at=revisions._now())
        await journal.commit(kind, org, rid, before, patch, changed, "edit" if before else "create",
                             source, previous_kind=previous_kind)
        return {"record_id": rid, "outcome": "updated" if before else "created", "changed": changed}


@workflow(name="docs_upsert_records", description="Sync asset fields and optional read-only integration cards by source system and source ID.", category="Bifrost Docs")
async def docs_upsert_records(source_system: str, records: list[dict[str, Any]]) -> dict[str, Any]:
    await docs_access.require_editor("Syncing records")
    await assets.require_ready()
    if not docs_access.caller_is_provider():
        raise UserError("Record sync requires a provider caller")
    source = _source(source_system)
    if not isinstance(records, list) or not 1 <= len(records) <= 100:
        raise UserError("Supply between 1 and 100 records")
    orgs = {item["id"] for item in (await docs_list_organizations())["organizations"]}
    types, allowed_orgs = await docs_access.staff_scope()
    if allowed_orgs is not None:
        orgs &= allowed_orgs
    items, results = {}, [{} for _ in records]
    for index, item in enumerate(records):
        try:
            if not isinstance(item, dict) or set(item) - {"card", "record_id"} != {"kind", "organization_id", "source_id", "values"}:
                raise UserError("Supply kind, organization_id, source_id and values")
            sid = _text(item["source_id"], "source_id")
            results[index] = {"source_id": sid}
            if _text(item["organization_id"], "organization_id") not in orgs:
                raise UserError("Organization unavailable")
            if not isinstance(item["kind"], str) or item["kind"] not in KINDS or not isinstance(item["values"], dict):
                raise UserError("Expected a configuration or custom asset and a values object")
            if "record_id" in item:
                item = {**item, "record_id": _text(item["record_id"], "record_id")}
            if "card" in item:
                item = {**item, "card": _card(item["card"], source)}
            if "flexible_asset_type_id" in item["values"]:
                type_id = _text(item["values"]["flexible_asset_type_id"], "asset type")
                item = {**item, "values": {**item["values"], "flexible_asset_type_id": type_id}}
            items[index] = {**item, "source_id": sid, "organization_id": item["organization_id"].strip()}
        except UserError as error:
            results[index].update(outcome="failed", error=str(error))
    counts = Counter(item["source_id"] for item in items.values())
    for index, item in list(items.items()):
        if counts[item["source_id"]] > 1:
            results[index].update(outcome="failed", error="Duplicate source ID in batch")
            del items[index]
    matches = await _lookup(source, list(counts)) if items else {}
    bindings, targets = await _linked_targets(source, items.values(), matches)
    ids = [rid for group in matches.values() for rid, _ in group] + list(targets)
    pending_ids = set()
    if ids:
        page = await tables.query(journal.JOURNAL, where={"purpose": "pending", "record_id": {"in": ids}},
                                  limit=500, skip_count=True)
        pending_ids = {row.data["record_id"] for row in page.documents}
    limit = asyncio.Semaphore(4)

    async def apply(index, item):
        async with limit:
            try:
                sid = item["source_id"]
                result = await _sync_one(source, item, matches[sid], bindings.get(sid), targets, pending_ids, orgs, types)
                results[index].update(result)
            except UserError as error:
                results[index].update(outcome="failed", error=str(error))
            except Exception:
                logging.getLogger(__name__).exception("Sync failed at input index %d", index)
                results[index].update(outcome="failed", error="Write interrupted. Retry this record.")

    await asyncio.gather(*(apply(i, item) for i, item in items.items()))
    outcomes = Counter(row["outcome"] for row in results)
    return {"processed": len(records), **{k: outcomes[k] for k in ("created", "updated", "unchanged", "failed")},
            "results": results}
