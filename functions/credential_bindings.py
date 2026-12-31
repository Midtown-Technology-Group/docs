"""Operator workflows for Bifrost Vault credential bindings (Vault ADR-0008, contract v1).

These are provider-administrator workflows, never agent tools. They expose no
credential, login, URL, note or Vault locator, and Docs has no resolver.

Both trust decisions fail closed until qualified:
``modules.credential_bindings.verify_provenance`` (attach) and
``verify_display_continuity`` (placeholders).

Writable Docs data (bindings, batches, source map, targets, mapping reads)
corroborates but cannot establish provenance or continuity. Live
prerequisites: the qualified handoff, serialized attach/withdrawal, and proof
of the actual table store's insert-conflict behavior.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any

from bifrost import UserError, context, integrations, organizations, workflow

from modules.record_tables import tables
from modules import credential_bindings as cb
from modules.docs_access import require_provider_admin

ACTION = "Credential binding operations"
_TUPLE = ("organization_id", "asset_kind", "asset_id", "purpose")


def _now() -> datetime:
    return datetime.now(timezone.utc)


@dataclass(frozen=True)
class CurrentMapping:
    source_organization_id: str
    mapping_id: str
    mapping_updated_at: str


async def _current_mapping(organization_id: str) -> CurrentMapping | None:
    """The org's IT Glue mapping, read explicitly for this organization (no default resolution)."""
    mapping = await integrations.get_mapping("IT Glue", scope=organization_id)
    if mapping is None or str(getattr(mapping, "organization_id", "") or "") != organization_id:
        return None
    entity = str(getattr(mapping, "entity_id", "") or "")
    mapping_id = str(getattr(mapping, "id", "") or "")
    updated = getattr(mapping, "updated_at", None)
    updated_at = updated.isoformat() if isinstance(updated, datetime) else str(updated or "")
    if not entity or not mapping_id or not updated_at:
        return None
    return CurrentMapping(entity, mapping_id, updated_at)


async def _active_organization(organization_id: str) -> bool:
    try:
        organization = await organizations.get(organization_id)
    except Exception:
        return False
    return str(getattr(organization, "id", "") or "") == organization_id and getattr(organization, "is_active", None) is True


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


async def _target_reason(
    organization_id: str, asset_kind: str, asset_id: str, source_organization_id: str, verified_imported_at: str | None
) -> str | None:
    """The one typed map-and-target validation used by attach and display."""
    if asset_kind == cb.ORGANIZATION_KIND:
        if asset_id != organization_id:
            return "organization binding names another organization"
        if verified_imported_at != cb.UNPARENTED:
            return "organization binding lacks verified unparented evidence"
        return None if await _active_organization(organization_id) else "organization is not active"
    mapped = await _unique_map(organization_id, asset_kind, asset_id)
    if mapped is None:
        return "record has no unique live source mapping"
    if str(mapped.get("source_organization_id") or "") != source_organization_id:
        return "record belongs to a different source organization"
    parent_source_id = str(mapped.get("source_id") or "")
    if not parent_source_id or cb.expected_asset_id(organization_id, asset_kind, parent_source_id) != asset_id:
        return "record ID is inconsistent with its source mapping"
    if not verified_imported_at or verified_imported_at != str(mapped.get("migrated_at") or ""):
        return "record changed since Vault verified the crosswalk"
    row = await tables.get(cb.ASSET_TABLES[asset_kind], asset_id)
    if not cb.is_live_target(getattr(row, "data", None), organization_id, asset_kind, parent_source_id):
        return "record is missing, archived, not source-owned or of a different kind"
    return None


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
    mapping = await _current_mapping(organization_id)
    if mapping is None or not await _active_organization(organization_id):
        raise UserError("This organization has no active IT Glue mapping")

    page = await tables.query(cb.SOURCE_MAP_TABLE, where={"organization_id": organization_id}, limit=limit, offset=offset)
    documents = list(page.documents or [])
    rows: list[dict[str, Any]] = []
    held = {"mapping_mismatch": 0, "inconsistent_id": 0, "not_live": 0}
    for document in documents:
        data = dict(document.data or {})
        kind = str(data.get("resource_type") or "")
        if kind not in cb.ASSET_KINDS:
            continue
        if str(data.get("source_organization_id") or "") != mapping.source_organization_id:
            held["mapping_mismatch"] += 1
            continue
        asset_id = str(data.get("destination_id") or "")
        parent_source_id = str(data.get("source_id") or "")
        if not parent_source_id or asset_id != cb.expected_asset_id(organization_id, kind, parent_source_id):
            held["inconsistent_id"] += 1
            continue
        row = await tables.get(cb.ASSET_TABLES[kind], asset_id)
        if not cb.is_live_target(getattr(row, "data", None), organization_id, kind, parent_source_id):
            held["not_live"] += 1
            continue
        rows.append(cb.crosswalk_row(data))
    return {
        "crosswalk_version": cb.CROSSWALK_VERSION,
        "organization_id": organization_id,
        "source_organization_id": mapping.source_organization_id,
        "mapping_id": mapping.mapping_id,
        "mapping_updated_at": mapping.mapping_updated_at,
        "rows": rows,
        "held": held,
        "next_offset": offset + len(documents) if len(documents) == limit else None,
    }


async def _require_current_scope(evidence: cb.Provenance) -> None:
    """Mapping continuity, active organization and validity window; rechecked before commit."""
    if not evidence.issued_at <= _now() < evidence.expires_at:
        raise UserError("Credential binding provenance is outside its validity window")
    mapping = await _current_mapping(evidence.organization_id)
    if mapping != CurrentMapping(evidence.source_organization_id, evidence.mapping_id, evidence.mapping_updated_at):
        raise UserError("The organization's IT Glue mapping differs from the approved pair")
    if not await _active_organization(evidence.organization_id):
        raise UserError("The organization is not active")



async def _batch_status(batch_id: str, cache: dict[str, str | None]) -> str | None:
    if batch_id not in cache:
        row = await tables.get(cb.BATCHES_TABLE, batch_id) if batch_id else None
        cache[batch_id] = str((row.data or {}).get("status") or "") if row is not None else None
    return cache[batch_id]


def _verified(evidence: cb.Provenance, binding: cb.Binding) -> str | None:
    return evidence.crosswalk.get(
        binding.organization_id if binding.asset_kind == cb.ORGANIZATION_KIND else binding.asset_id
    )


async def _row_reason(
    binding: cb.Binding,
    data: dict[str, Any],
    *,
    batch_id: str,
    receipt_status: str | None,
    evidence: cb.Provenance,
    statuses: dict[str, str | None],
) -> str | None:
    """Whether an existing binding row is consistent with this verified batch.

    A row of this batch that is ``active`` while the receipt is still
    ``applying`` is a normal staged state the writer itself creates; it stays
    hidden until the receipt commits and an exact retry resumes it.
    """
    state = data.get("state")
    if state == cb.WITHDRAWN:
        return "binding ID was withdrawn and cannot be reused"
    if state not in {cb.PENDING, cb.ACTIVE}:
        return "binding is in an unknown state"
    if {key: data.get(key) for key in _TUPLE} != {key: getattr(binding, key) for key in _TUPLE}:
        return "binding ID is already attached to a different record"
    if (data.get("source_organization_id"), data.get("mapping_id"), data.get("mapping_updated_at")) != (
        evidence.source_organization_id, evidence.mapping_id, evidence.mapping_updated_at
    ):
        return "binding was verified under a different approved pair or mapping"
    if data.get("verified_imported_at") != _verified(evidence, binding):
        return "binding was verified against a different crosswalk snapshot"
    if data.get("batch_id") == batch_id:
        if receipt_status is None:
            return "binding exists without its batch receipt"
        if state == cb.PENDING and receipt_status == cb.BATCH_APPLIED:
            return "binding is still pending in an applied batch"
        return None
    # Only a current, verified association in the same scope is a no-op;
    # another batch's unfinished row is never adopted or published here.
    if state != cb.ACTIVE or await _batch_status(str(data.get("batch_id") or ""), statuses) != cb.BATCH_APPLIED:
        return "binding belongs to another batch that is not applied"
    return None


async def _final_gate(parsed: cb.Batch, evidence: cb.Provenance) -> None:
    """Validate the complete final set and the scope immediately before the receipt commits."""
    statuses: dict[str, str | None] = {parsed.batch_id: cb.BATCH_APPLYING}
    rejections: list[str] = []
    for index, binding in enumerate(parsed.bindings):
        row = await tables.get(cb.BINDINGS_TABLE, binding.binding_id)
        if row is None:
            reason: str | None = "binding row is missing"
        else:
            data = dict(row.data or {})
            reason = await _row_reason(
                binding, data, batch_id=parsed.batch_id, receipt_status=cb.BATCH_APPLYING,
                evidence=evidence, statuses=statuses,
            )
            if reason is None and data.get("state") != cb.ACTIVE:
                reason = "binding was not activated"
        if reason is None:
            reason = await _target_reason(
                binding.organization_id, binding.asset_kind, binding.asset_id,
                evidence.source_organization_id, _verified(evidence, binding),
            )
        if reason:
            rejections.append(f"binding {index}: {reason}")
    if rejections:
        raise UserError("Credential binding batch was not committed; it stays hidden. " + "; ".join(rejections[:20]))
    await _require_current_scope(evidence)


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
    if evidence.batch_digest != parsed.digest or evidence.organization_id != parsed.organization_id:
        raise UserError("Credential binding provenance does not match this batch")
    await _require_current_scope(evidence)

    prior = await tables.get(cb.BATCHES_TABLE, parsed.batch_id)
    prior_status: str | None = None
    if prior is not None:
        prior_data = dict(prior.data or {})
        prior_status = str(prior_data.get("status") or "")
        if prior_data.get("digest") != parsed.digest:
            raise UserError("This batch ID was already used with different content")
        if prior_status not in cb.BATCH_STATUSES:
            raise UserError("This batch is in an unknown state")
        if (prior_data.get("organization_id"), prior_data.get("source_organization_id")) != (
            evidence.organization_id, evidence.source_organization_id
        ):
            raise UserError("This batch was received for a different approved pair")

    statuses: dict[str, str | None] = {parsed.batch_id: prior_status}
    rejections: list[str] = []
    new_bindings: list[cb.Binding] = []
    unchanged = 0
    for index, binding in enumerate(parsed.bindings):
        existing = await tables.get(cb.BINDINGS_TABLE, binding.binding_id)
        reason: str | None = None
        if existing is None:
            if prior_status == cb.BATCH_APPLIED:
                # Never recreate a row missing from an applied batch.
                reason = "binding is missing from an applied batch"
            else:
                new_bindings.append(binding)
        else:
            data = dict(existing.data or {})
            reason = await _row_reason(
                binding, data, batch_id=parsed.batch_id, receipt_status=prior_status,
                evidence=evidence, statuses=statuses,
            )
            if reason is None and data.get("batch_id") != parsed.batch_id:
                unchanged += 1
        if reason is None:
            reason = await _target_reason(
                binding.organization_id, binding.asset_kind, binding.asset_id,
                evidence.source_organization_id, _verified(evidence, binding),
            )
        if reason:
            rejections.append(f"binding {index}: {reason}")
    if rejections:
        raise UserError("Credential binding batch rejected; nothing was applied. " + "; ".join(rejections[:20]))
    if prior_status == cb.BATCH_APPLIED:
        return {"batch_id": parsed.batch_id, "status": "already_applied", "attached": 0, "unchanged": len(parsed.bindings)}

    received_at = _now().isoformat()
    if prior is None:
        await tables.insert(cb.BATCHES_TABLE, {
            "organization_id": evidence.organization_id,
            "source_organization_id": evidence.source_organization_id,
            "digest": parsed.digest,
            "binding_count": len(parsed.bindings),
            "status": cb.BATCH_APPLYING,
            "received_at": received_at,
        }, id=parsed.batch_id)
    for binding in new_bindings:
        # insert (never upsert): a concurrent writer of the same binding ID fails instead of overwriting.
        await tables.insert(cb.BINDINGS_TABLE, {
            **{key: getattr(binding, key) for key in _TUPLE},
            "source_organization_id": evidence.source_organization_id,
            "mapping_id": evidence.mapping_id,
            "mapping_updated_at": evidence.mapping_updated_at,
            "verified_imported_at": _verified(evidence, binding),
            "batch_id": parsed.batch_id,
            "state": cb.PENDING,
            "attached_at": received_at,
        }, id=binding.binding_id)

    # Rows are staged: nothing displays until the receipt reads ``applied``.
    await _require_current_scope(evidence)
    for binding in parsed.bindings:
        row = await tables.get(cb.BINDINGS_TABLE, binding.binding_id)
        data = dict(getattr(row, "data", None) or {})
        if data.get("batch_id") == parsed.batch_id and data.get("state") == cb.PENDING:
            await tables.update(cb.BINDINGS_TABLE, binding.binding_id, {"state": cb.ACTIVE})
    # Commit gate: re-read and validate the final set, then scope and time, right before the receipt write.
    await _final_gate(parsed, evidence)
    # The gate's scope reads await; re-check the window with nothing awaited before the receipt write.
    applied_at = _now()
    if not evidence.issued_at <= applied_at < evidence.expires_at:
        raise UserError("Credential binding provenance is outside its validity window")
    await tables.update(cb.BATCHES_TABLE, parsed.batch_id, {"status": cb.BATCH_APPLIED, "applied_at": applied_at.isoformat()})
    return {"batch_id": parsed.batch_id, "status": "applied", "attached": len(new_bindings), "unchanged": unchanged}


@workflow(
    name="docs_credential_placeholders",
    description="Count the Bifrost Vault credential placeholders currently shown for one Docs record (operator only).",
)
async def docs_credential_placeholders(organization_id: str, asset_kind: str, asset_id: str) -> dict[str, int]:
    await require_provider_admin(ACTION, context)
    if asset_kind not in cb.ASSET_KINDS and asset_kind != cb.ORGANIZATION_KIND:
        raise UserError("Unsupported asset kind")
    return await _placeholder_counts(organization_id, asset_kind, asset_id)


async def _placeholder_counts(organization_id: str, asset_kind: str, asset_id: str) -> dict[str, int]:
    """Keep private row data out of the workflow's captured local variables."""
    rows: list[dict[str, Any]] = []
    for state in (cb.PENDING, cb.ACTIVE):
        page = await tables.query(
            cb.BINDINGS_TABLE,
            where={"organization_id": organization_id, "asset_kind": asset_kind, "asset_id": asset_id, "state": state},
            limit=1000,
        )
        # The binding ID is the document ID, never a value from the writable row body.
        rows.extend({**dict(row.data or {}), "binding_id": str(row.id)} for row in page.documents or [])
    if not rows:
        return {"credentials": 0, "suppressed": 0}
    shown = 0
    statuses: dict[str, str | None] = {}
    try:
        mapping = await _current_mapping(organization_id)
        if mapping is None or not await _active_organization(organization_id):
            return {"credentials": 0, "suppressed": len(rows)}
        current = {"source_organization_id": mapping.source_organization_id, "mapping_id": mapping.mapping_id,
                   "mapping_updated_at": mapping.mapping_updated_at}
        for row in rows:
            if row.get("state") != cb.ACTIVE:
                continue
            if await _batch_status(str(row.get("batch_id") or ""), statuses) != cb.BATCH_APPLIED:
                continue  # staged, interrupted or a row without a receipt
            if (row.get("source_organization_id"), row.get("mapping_id"), row.get("mapping_updated_at")) != (
                mapping.source_organization_id, mapping.mapping_id, mapping.mapping_updated_at
            ):
                continue  # remapped, or remapped and restored since verification
            if await _target_reason(organization_id, asset_kind, asset_id,
                                    mapping.source_organization_id, row.get("verified_imported_at")):
                continue
            if cb.verify_display_continuity(dict(row), dict(current)) is True:
                shown += 1
    except Exception:
        # Suppress on uncertainty: anything unreadable shows nothing.
        return {"credentials": 0, "suppressed": len(rows)}
    return {"credentials": shown, "suppressed": len(rows) - shown}
