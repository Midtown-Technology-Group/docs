"""Serialize Docs record writes across workers and replay incomplete history writes."""
from __future__ import annotations

import asyncio
import json
import uuid
from contextlib import asynccontextmanager

from bifrost import UserError, context, tables

from modules import assets, docs_access, revisions
from modules.asset_traits import public_trait_keys

JOURNAL = "docs-record-writes"
AUDIT = "docs-audit-events"
CARD_LABEL = "Integration card"


def key(*parts: str) -> str:
    return str(uuid.uuid5(uuid.NAMESPACE_URL, json.dumps(["bifrost-docs", *parts])))


@asynccontextmanager
async def exclusive(org: str, kind: str, record_id: str):
    # Insert is create-only. Never steal an existing lock based on a client clock.
    lock = key("lock", record_id) if kind in {"configurations", "flexible-assets"} else key("lock", org, kind, record_id)
    for delay in (0.05, 0.15, 0.3, 0.5, None):
        try:
            await tables.insert(JOURNAL, {
                "organization_id": org, "kind": kind, "record_id": record_id,
                "purpose": "lock", "created_at": revisions._now(),
            }, id=lock, scope=org)
            break
        except Exception:
            if not await tables.get(JOURNAL, lock, scope=org):
                raise
            if delay is None:
                raise UserError("Another write is outstanding for this record. Retry after it finishes.") from None
            await asyncio.sleep(delay)
    try:
        yield
    finally:
        await tables.delete_document(JOURNAL, lock, scope=org)


async def pending(org: str, kind: str, record_id: str) -> dict:
    row = await tables.get(JOURNAL, key("pending", record_id), scope=org)
    return row.data["payload"] if row else {}


async def finish(org: str, kind: str, record_id: str, operation: dict, current: dict) -> None:
    """Replay only committed writes. The operation ID was saved with the target in one row write."""
    token = operation["token"]
    if current.get("docs_write_id") == token:
        previous_table = operation.get("previous_table")
        if previous_table:
            old = await tables.get(previous_table, record_id, scope=operation["revision"]["organization_id"])
            if old:
                if old.data.get("docs_write_id") != operation["previous"]:
                    raise UserError("An interrupted conversion needs review.")
                if await tables.delete_document(previous_table, record_id, scope=operation["revision"]["organization_id"]) is False:
                    raise UserError("Retry the interrupted conversion.")
        # Distinct IDs make both effects idempotent even on lost acknowledgements.
        if not operation.get("audit_only"):
            revision = operation["revision"]
            await tables.upsert(revisions.REVISIONS_TABLE, key("revision", token), revision, scope=revision["organization_id"])
            await revisions._prune(revision["kind"], record_id, revision["organization_id"])
        await tables.upsert(AUDIT, key("audit", token), operation["audit"], scope=org)
    elif current.get("docs_write_id") != operation["previous"]:
        raise UserError("An interrupted change needs review before this record can be written.")
    await tables.delete_document(JOURNAL, key("pending", record_id), scope=org)


async def commit(kind: str, org: str, record_id: str, prior: dict, patch: dict,
                 changed: list[str], action: str, source: str, *, previous_kind: str | None = None) -> None:
    """Must be called under exclusive(), after recovery and authorization."""
    table, _ = revisions.tracked(kind)
    token = str(uuid.uuid4())
    now = revisions._now()
    actor, _ = docs_access._identity()
    name = getattr(context, "name", None) if str(getattr(context, "user_id", "")) == actor else None
    verb = {"create": "created", "edit": "updated", "restore": "restored"}[action]
    previous_kind = previous_kind or kind
    previous_org = prior.get("organization_id", org)
    history_kind = "flexible-assets" if previous_kind in assets.KINDS else previous_kind
    snapshot = revisions.snapshot(history_kind, patch if action == "create" else prior)
    audit_fields = list(changed)
    if history_kind == "flexible-assets":
        keys = await public_trait_keys(snapshot["flexible_asset_type_id"])
        snapshot["traits"] = {k: v for k, v in (snapshot.get("traits") or {}).items() if k in keys}
    if kind == "flexible-assets" and "Fields" in audit_fields:
        keys = await public_trait_keys(patch.get("flexible_asset_type_id") or prior["flexible_asset_type_id"])
        old, new = prior.get("traits") or {}, patch.get("traits") or {}
        audit_fields.remove("Fields")
        audit_fields.extend(f"traits.{k}" for k in sorted(keys) if old.get(k) != new.get(k) or (k in old) != (k in new))
    operation = {
        "token": token, "previous": prior.get("docs_write_id"),
        # Source telemetry must not evict restorable edits from the 50-entry history.
        "audit_only": changed == [CARD_LABEL],
        "previous_table": (revisions.tracked(previous_kind)[0]
                           if previous_kind != kind and revisions.tracked(previous_kind)[0] != table else None),
        "revision": {
            "organization_id": previous_org, "kind": history_kind, "record_id": record_id,
            "action": action, "created_at": now, "actor_id": actor, "actor_name": name,
            "values": snapshot,
        },
        "audit": {
            "organization_id": org, "event_type": f"record.{verb}", "entity_type": kind,
            "entity_id": record_id, "summary": f"{verb.capitalize()} {patch.get('name') or prior.get('name') or 'record'}",
            "actor": actor, "actor_name": name, "occurred_at": now,
            "metadata": {"fields": audit_fields, "source": source},
        },
    }
    await tables.insert(JOURNAL, {
        "purpose": "pending", "organization_id": org, "kind": kind,
        "record_id": record_id, "created_at": now, "payload": operation,
    }, id=key("pending", record_id), scope=org)
    data = {**assets.asset_fields(kind, patch), "docs_write_id": token}
    if kind == "configurations" and action != "create":
        # The legacy adapter supplies create defaults even for a card-only patch.
        if "traits" not in patch:
            data.pop("traits", None)
        if "restricted" not in patch:
            data["restricted"] = prior.get("restricted", False)
    if prior and kind in assets.KINDS and data.get("flexible_asset_type_id", prior.get("flexible_asset_type_id")) != prior.get("flexible_asset_type_id"):
        retained = {
            "organization_id", "source_system", "source_id", "source_updated_at", "archived", "restricted",
            "name", "is_enabled", "flexible_asset_type_id", "docs_write_id", "integration_card",
            "integration_cards", "integration_card_search", *revisions.tracked(kind)[1],
        }
        data.update({field: None for field in prior if field not in retained})
    if action == "create":
        await tables.insert(table, data, id=record_id, scope=org)
    else:
        if await tables.update(table, record_id, data, scope=org) is None:
            raise UserError("The record no longer exists.")
    await finish(org, kind, record_id, operation, data)
