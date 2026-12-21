"""Operator workflows for Bifrost Vault credential bindings (Vault ADR-0008, contract v1).

These are provider-administrator workflows, never agent tools. They expose no
credential, login, URL, note or Vault locator, and Docs has no resolver.
Attaching is disabled until the Vault handoff provenance is qualified
(``modules.credential_bindings.verify_provenance`` fails closed).

Live prerequisite (documented, not solved here): the IT Glue organization
mapping has no revision. A remap that changes back between two reads cannot
be detected, so display suppresses on any uncertainty and attach re-reads the
mapping, but a remap-and-restore window needs a mapping revision before live use.
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from bifrost import UserError, context, integrations, organizations, tables, workflow

from modules import credential_bindings as cb
from modules.docs_access import require_provider_admin

ACTION = "Credential binding operations"


def _now() -> datetime:
    return datetime.now(timezone.utc)


async def _current_source_org(organization_id: str) -> str | None:
    connection = await integrations.get("IT Glue", scope=organization_id)
    entity = str(getattr(connection, "entity_id", "") or "") if connection is not None else ""
    return entity or None


async def _live_target(organization_id: str, asset_kind: str, asset_id: str) -> bool:
    row = await tables.get(cb.ASSET_TABLES[asset_kind], asset_id)
    return cb.is_live_target(getattr(row, "data", None), organization_id, asset_kind)


async def _unique_map(organization_id: str, asset_kind: str, asset_id: str) -> dict[str, Any] | None:
    page = await tables.query(
        cb.SOURCE_MAP_TABLE,
        where={"organization_id": organization_id, "resource_type": asset_kind, "destination_id": asset_id},
        limit=2,
    )
    rows = list(page.documents or [])
    if len(rows) != 1:
        return None
    return dict(rows[0].data or {})


@workflow(
    name="docs_credential_crosswalk",
    description="Project one organization's live imported IT Glue parents for Bifrost Vault credential binding (operator only).",
)
async def docs_credential_crosswalk(organization_id: str, offset: int = 0, limit: int = 500) -> dict[str, Any]:
    await require_provider_admin(ACTION, context)
    try:
        organization_id = cb._canonical_uuid(organization_id, "organization_id")
    except cb.BindingError as exc:
        raise UserError(str(exc)) from None
    if type(offset) is not int or offset < 0 or type(limit) is not int or not 1 <= limit <= 1000:
        raise UserError("offset must be non-negative and limit between 1 and 1000")
    source_org = await _current_source_org(organization_id)
    if source_org is None:
        raise UserError("This organization has no IT Glue mapping")

    page = await tables.query(cb.SOURCE_MAP_TABLE, where={"organization_id": organization_id}, limit=limit, offset=offset)
    documents = list(page.documents or [])
    rows: list[dict[str, Any]] = []
    held = {"mapping_mismatch": 0, "inconsistent_id": 0, "not_live": 0}
    for document in documents:
        data = dict(document.data or {})
        kind = str(data.get("resource_type") or "")
        if kind not in cb.ASSET_KINDS:
            continue
        if str(data.get("source_organization_id") or "") != source_org:
            held["mapping_mismatch"] += 1
            continue
        asset_id = str(data.get("destination_id") or "")
        if asset_id != cb.expected_asset_id(organization_id, kind, str(data.get("source_id") or "")):
            held["inconsistent_id"] += 1
            continue
        if not await _live_target(organization_id, kind, asset_id):
            held["not_live"] += 1
            continue
        rows.append(cb.crosswalk_row(data))
    return {
        "crosswalk_version": cb.CROSSWALK_VERSION,
        "organization_id": organization_id,
        "source_organization_id": source_org,
        "rows": rows,
        "held": held,
        "next_offset": offset + len(documents) if len(documents) == limit else None,
    }


async def _validate_binding(
    binding: cb.Binding, evidence: cb.Provenance, existing: Any
) -> tuple[str | None, bool]:
    """(rejection reason or None, unchanged)."""
    if existing is not None:
        data = dict(existing.data or {})
        if data.get("state") != cb.ACTIVE:
            return "binding ID was withdrawn and cannot be reused", False
        stored = {key: data.get(key) for key in ("organization_id", "asset_kind", "asset_id", "purpose")}
        wanted = {key: getattr(binding, key) for key in ("organization_id", "asset_kind", "asset_id", "purpose")}
        if stored != wanted:
            return "binding ID is already attached to a different record", False
        unchanged = True
    else:
        unchanged = False

    if binding.asset_kind == cb.ORGANIZATION_KIND:
        if evidence.crosswalk.get(binding.organization_id) != cb.UNPARENTED:
            return "organization binding lacks verified unparented evidence", unchanged
        try:
            await organizations.get(binding.organization_id)
        except Exception:
            return "organization is not live", unchanged
        return None, unchanged

    mapped = await _unique_map(binding.organization_id, binding.asset_kind, binding.asset_id)
    if mapped is None:
        return "record has no unique live source mapping", unchanged
    if str(mapped.get("source_organization_id") or "") != evidence.source_organization_id:
        return "record belongs to a different source organization", unchanged
    if cb.expected_asset_id(binding.organization_id, binding.asset_kind, str(mapped.get("source_id") or "")) != binding.asset_id:
        return "record ID is inconsistent with its source mapping", unchanged
    verified_at = evidence.crosswalk.get(binding.asset_id)
    if not verified_at or verified_at != str(mapped.get("migrated_at") or ""):
        return "record changed since Vault verified the crosswalk", unchanged
    if not await _live_target(binding.organization_id, binding.asset_kind, binding.asset_id):
        return "record is missing, archived or of a different kind", unchanged
    return None, unchanged


@workflow(
    name="docs_credential_bindings_attach",
    description="Attach a verified Bifrost Vault binding batch to imported Docs records (operator only).",
)
async def docs_credential_bindings_attach(batch: str, provenance: dict[str, Any] | None = None) -> dict[str, Any]:
    await require_provider_admin(ACTION, context)
    try:
        parsed = cb.parse_batch(batch)
        evidence = cb.verify_provenance(batch, parsed, provenance)
    except cb.BindingError as exc:
        raise UserError(str(exc)) from None

    now = _now()
    if evidence.batch_digest != parsed.digest or evidence.organization_id != parsed.organization_id:
        raise UserError("Credential binding provenance does not match this batch")
    if not evidence.issued_at <= now < evidence.expires_at:
        raise UserError("Credential binding provenance is outside its validity window")
    if await _current_source_org(parsed.organization_id) != evidence.source_organization_id:
        raise UserError("The organization's IT Glue mapping differs from the approved pair")

    prior = await tables.get(cb.BATCHES_TABLE, parsed.batch_id)
    if prior is not None:
        prior_data = dict(prior.data or {})
        if prior_data.get("digest") != parsed.digest:
            raise UserError("This batch ID was already used with different content")
        if prior_data.get("status") == "applied":
            return {"batch_id": parsed.batch_id, "status": "already_applied", "attached": 0,
                    "unchanged": len(parsed.bindings)}

    rejections: list[str] = []
    new_bindings: list[cb.Binding] = []
    unchanged = 0
    for index, binding in enumerate(parsed.bindings):
        existing = await tables.get(cb.BINDINGS_TABLE, binding.binding_id)
        reason, same = await _validate_binding(binding, evidence, existing)
        if reason:
            rejections.append(f"binding {index}: {reason}")
        elif same:
            unchanged += 1
        else:
            new_bindings.append(binding)
    if rejections:
        raise UserError("Credential binding batch rejected; nothing was applied. " + "; ".join(rejections[:20]))

    attached_at = now.isoformat()
    if prior is None:
        await tables.insert(cb.BATCHES_TABLE, {
            "organization_id": parsed.organization_id,
            "source_organization_id": evidence.source_organization_id,
            "digest": parsed.digest,
            "binding_count": len(parsed.bindings),
            "status": "applying",
            "received_at": attached_at,
        }, id=parsed.batch_id)
    for binding in new_bindings:
        # insert (never upsert): a concurrent writer of the same binding ID fails instead of overwriting.
        await tables.insert(cb.BINDINGS_TABLE, {
            **{key: value for key, value in binding.as_dict().items() if key != "binding_id"},
            "source_organization_id": evidence.source_organization_id,
            "batch_id": parsed.batch_id,
            "state": cb.ACTIVE,
            "attached_at": attached_at,
        }, id=binding.binding_id)
    await tables.update(cb.BATCHES_TABLE, parsed.batch_id, {"status": "applied", "applied_at": _now().isoformat()})
    return {"batch_id": parsed.batch_id, "status": "applied", "attached": len(new_bindings), "unchanged": unchanged}


@workflow(
    name="docs_credential_placeholders",
    description="Count the Bifrost Vault credential placeholders currently shown for one Docs record (operator only).",
)
async def docs_credential_placeholders(organization_id: str, asset_kind: str, asset_id: str) -> dict[str, int]:
    await require_provider_admin(ACTION, context)
    if asset_kind not in cb.ASSET_KINDS and asset_kind != cb.ORGANIZATION_KIND:
        raise UserError("Unsupported asset kind")
    page = await tables.query(
        cb.BINDINGS_TABLE,
        where={"organization_id": organization_id, "asset_kind": asset_kind, "asset_id": asset_id, "state": cb.ACTIVE},
        limit=1000,
    )
    rows = [dict(row.data or {}) for row in page.documents or []]
    if not rows:
        return {"credentials": 0, "suppressed": 0}
    try:
        source_org = await _current_source_org(organization_id)
        if asset_kind == cb.ORGANIZATION_KIND:
            await organizations.get(organization_id)
            target_ok = asset_id == organization_id
        else:
            mapped = await _unique_map(organization_id, asset_kind, asset_id)
            target_ok = (
                mapped is not None
                and str(mapped.get("source_organization_id") or "") == source_org
                and await _live_target(organization_id, asset_kind, asset_id)
            )
    except Exception:
        # Suppress on uncertainty: an unreadable mapping or target shows nothing.
        return {"credentials": 0, "suppressed": len(rows)}
    shown = sum(1 for row in rows if target_ok and source_org and row.get("source_organization_id") == source_org)
    return {"credentials": shown, "suppressed": len(rows) - shown}
