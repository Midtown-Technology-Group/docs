"""Record edits with revision history, and viewing or restoring earlier revisions."""

from __future__ import annotations

from contextlib import nullcontext
from typing import Any

from bifrost import UserError, context, workflow

from modules.record_tables import tables
from modules import assets, docs_access, record_journal, revisions
from functions import record_writes
from modules.record_references import validate_document_references
from modules.asset_traits import public_trait_keys
from modules.document_metadata import METADATA_FIELDS, normalize as normalize_document_metadata

EDITABLE_KINDS = ("configurations", "locations", "domains", "ssl-certificates", "flexible-assets", "passwords")
_MAX_TEXT = 100_000


def _data(row: Any) -> dict[str, Any]:
    data = getattr(row, "data", None)
    return dict(data) if isinstance(data, dict) else {}


async def _authorized_record(kind: str, record_id: str, *, write: bool) -> tuple[str, dict[str, Any], str]:
    """Load a tracked record the caller may read (or edit) and return (id, data, organization_id)."""
    try:
        table, _ = revisions.tracked(kind)
    except ValueError:
        raise UserError("This kind of record has no revision history") from None
    row_id = str(record_id or "").strip()
    row = await tables.get(table, row_id) if row_id else None
    if row is None or not assets.matches_kind(kind, _data(row)):
        raise UserError("Record not found")
    data = _data(row)
    org_id = str(data.get("organization_id") or "")
    caller_org = str(getattr(context, "org_id", "") or "")
    if not org_id or (not docs_access.caller_is_provider(context) and org_id != caller_org):
        raise UserError("Record not found")
    asset_type = str(data.get("flexible_asset_type_id") or "") or None
    await docs_access.require_type(org_id, kind, asset_type)
    await docs_access.require_unrestricted_or_admin(data, "This record")
    if write:
        await docs_access.require_editor("Changing a record")
    return row_id, data, org_id


def _clean(kind: str, values: dict[str, Any]) -> dict[str, Any]:
    _, fields = revisions.tracked(kind)
    allowed = [field for field in fields if field not in revisions.SECRET_FIELDS]
    unknown = sorted(set(values) - set(allowed))
    if unknown:
        raise UserError(f"These fields cannot be edited: {', '.join(unknown)}")
    cleaned: dict[str, Any] = {}
    for key, value in values.items():
        if key == "traits":
            if not isinstance(value, dict):
                raise UserError("Asset fields must be an object")
        elif value is not None and not isinstance(value, (str, int, float, bool)):
            raise UserError(f"{key} must be text")
        if isinstance(value, str) and len(value) > _MAX_TEXT:
            raise UserError(f"{key} is too long")
        cleaned[key] = value
    if "name" in cleaned and not str(cleaned["name"] or "").strip():
        raise UserError("A name is required")
    return cleaned


async def _audit(org_id: str, event_type: str, record_id: str, kind: str, summary: str, metadata: dict[str, Any]) -> None:
    actor, actor_name = docs_access.audit_actor(context)
    await tables.insert("docs-audit-events", {
        "organization_id": org_id,
        "event_type": event_type,
        "entity_type": kind,
        "entity_id": record_id,
        "summary": summary,
        "actor": actor or "workflow",
        "actor_name": actor_name,
        "occurred_at": revisions._now(),
        "metadata": metadata,
    })


@workflow(name="docs_update_record", description="Edit a configuration, location, domain, certificate, custom asset, or a password's details (never its value), keeping a revision of the previous values.", category="Bifrost Docs")
async def docs_update_record(kind: str, record_id: str, values: dict[str, Any]) -> dict[str, Any]:
    if kind not in EDITABLE_KINDS:
        raise UserError("This kind of record is edited elsewhere")
    if kind in record_writes.KINDS:
        await assets.require_ready()
    row_id, data, org_id = await _authorized_record(kind, record_id, write=True)
    if kind in record_writes.KINDS:
        result = await record_writes._write(kind, org_id, row_id, values)
        return {"record_id": row_id, "changed": result["changed"]}
    changes = _clean(kind, dict(values or {}))
    if kind in {"locations", "domains", "ssl-certificates"} and isinstance(changes.get("notes"), str) and changes["notes"] != data.get("notes"):
        await validate_document_references(org_id, changes["notes"], str(data.get("notes") or ""))
    changed = revisions.changed_fields(kind, data, {**data, **changes})
    if not changed:
        return {"record_id": row_id, "changed": []}
    table, _ = revisions.tracked(kind)
    await revisions.record(kind, row_id, org_id, data)
    await tables.update(table, row_id, changes, scope=org_id)
    await _audit(org_id, "record.updated", row_id, kind, f"Edited {data.get('name') or 'a record'}", {"fields": changed})
    return {"record_id": row_id, "changed": changed}


@workflow(
    name="docs_set_password_archived",
    description="Archive or unarchive a password record.",
    category="Bifrost Docs",
)
async def docs_set_password_archived(password_id: str, archived: bool) -> dict[str, Any]:
    row_id, data, org_id = await _authorized_record("passwords", password_id, write=True)
    if bool(data.get("archived")) != archived:
        table, _ = revisions.tracked("passwords")
        if await tables.update(table, row_id, {"archived": archived}, scope=org_id) is None:
            raise UserError("Record not found")
    return {"record_id": row_id, "archived": archived}


@workflow(name="docs_list_revisions", description="Earlier revisions of a document or record, newest first, without secret values.", category="Bifrost Docs")
async def docs_list_revisions(kind: str, record_id: str) -> dict[str, Any]:
    if kind in record_writes.KINDS:
        await assets.require_ready()
    row_id, data, org_id = await _authorized_record(kind, record_id, write=False)
    history_kind = "flexible-assets" if kind in assets.KINDS else kind
    rows = await revisions.history(history_kind, row_id, org_id)
    keys = await public_trait_keys(data["flexible_asset_type_id"]) if kind in assets.KINDS else set()

    def visible(values):
        result = revisions.public_values(kind, values)
        if kind in assets.KINDS:
            traits = values.get("traits")
            result["traits"] = {k: v for k, v in traits.items() if k in keys} if isinstance(traits, dict) else {}
        return result

    items = []
    newer = revisions.snapshot(kind, data)  # each revision is compared with the state that replaced it
    for revision_id, revision in rows:
        values = revision.get("values") if isinstance(revision.get("values"), dict) else {}
        if revision.get("kind") != history_kind or (kind in assets.KINDS and
                values.get("flexible_asset_type_id") != data.get("flexible_asset_type_id")):
            continue
        items.append({
            "id": revision_id,
            "created_at": revision.get("created_at"),
            "actor_name": revision.get("actor_name"),
            "action": revision.get("action") or "edit",
            "changed": [] if revision.get("action") == "create" else revisions.changed_fields(kind, values, newer),
            "values": visible(values),
        })
        newer = values
    return {"kind": kind, "record_id": row_id, "current": visible(revisions.snapshot(kind, data)), "revisions": items}


@workflow(name="docs_restore_revision", description="Restore a document or record to an earlier revision (the current state is kept as a new revision).", category="Bifrost Docs")
async def docs_restore_revision(revision_id: str) -> dict[str, Any]:
    rev_id = str(revision_id or "").strip()
    revision = await revisions.get(rev_id)
    if revision is None:
        raise UserError("Revision not found")
    kind = str(revision.get("kind") or "")
    if kind in record_writes.KINDS:
        await assets.require_ready()
    row_id, data, org_id = await _authorized_record(kind, str(revision.get("record_id") or ""), write=True)
    if str(revision.get("organization_id") or "") != org_id:
        raise UserError("Revision not found")
    values = revision.get("values") if isinstance(revision.get("values"), dict) else {}
    _, fields = revisions.tracked(kind)
    restored = {field: values.get(field) for field in fields if field in values}
    if kind in record_writes.KINDS:
        if kind == "flexible-assets" and restored.get("traits", {}) is None:
            restored["traits"] = {}
        result = await record_writes._write(kind, org_id, row_id, restored, action="restore")
        return {"record_id": row_id, "changed": result["changed"]}
    if kind == "documents":
        # Revisions are durable data. Validate their optional metadata again
        # before restoring so malformed historical rows cannot bypass the same
        # constraints enforced by document edit workflows.
        restored.update(normalize_document_metadata({
            field: "" if restored[field] is None else restored[field]
            for field in METADATA_FIELDS
            if field in restored
        }))
    if kind == "documents" and restored.get("folder_id") and restored["folder_id"] != data.get("folder_id"):
        folder = await tables.get("docs-document-folders", str(restored["folder_id"]))
        if folder is None or (not docs_access.is_unrestricted(_data(folder)) and not await docs_access.caller_is_docs_admin()):
            restored.pop("folder_id")  # the old folder is gone or now restricted; keep the current one
    lock = record_journal.exclusive(org_id, kind, row_id) if kind == "passwords" else nullcontext()
    async with lock:
        if kind == "passwords":
            _, data, current_org = await _authorized_record(kind, row_id, write=True)
            if current_org != org_id:
                raise UserError("Revision not found")
        changed = revisions.changed_fields(kind, data, {**data, **restored})
        if not changed:
            return {"record_id": row_id, "changed": []}
        table, _ = revisions.tracked(kind)
        await revisions.record(kind, row_id, org_id, data, action="restore")
        await tables.update(table, row_id, restored, scope=org_id)
    if kind == "documents":
        from functions.indexing import sync_document_index
        try:
            await sync_document_index(org_id, row_id)
        except Exception:  # noqa: BLE001 - the restore stands; the index catches up on the next edit or sync
            pass
    await _audit(org_id, "record.restored", row_id, kind, f"Restored an earlier revision of {data.get('name') or 'a record'}", {"fields": changed})
    return {"record_id": row_id, "changed": changed}
