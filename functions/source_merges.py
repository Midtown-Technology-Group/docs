"""Operator workflows that import one IT Glue organization into another organization's Docs.

See ``modules/source_orgs.py`` for the rule and docs/MIGRATING_FROM_ITGLUE.md
for how to use them. They only record the choice; the next import applies it.
"""

from __future__ import annotations

from typing import Any

from bifrost import UserError, integrations, workflow

from modules.record_tables import tables
from functions.migration import (
    ACTIVE_STATUSES,
    MAP_TABLE,
    RUNS_TABLE,
    _data,
    _now,
    _require_migration_operator,
    _write_audit,
)
from modules import source_orgs
from modules.itglue_api import ITGlueClient, ITGlueError, attributes, resource_id
from modules.migration_core import attr


async def _require_idle() -> None:
    for status in sorted(ACTIVE_STATUSES):
        page = await tables.query(RUNS_TABLE, where={"status": status}, limit=1)
        if page.documents:
            raise UserError("Wait for the active migration to finish or cancel it before changing where IT Glue records import")


async def _source_name(target_id: str, source_id: str) -> str:
    """Confirm that the IT Glue organization exists before its ID is trusted."""
    connection = await integrations.get("IT Glue", scope=target_id)
    if connection is None or not connection.config.get("api_key"):
        raise UserError("The IT Glue Integration has no API key configured")
    base_url = str(connection.config.get("base_url") or "https://api.itglue.com")
    async with ITGlueClient(str(connection.config["api_key"]), base_url=base_url) as client:
        try:
            found = (await client.get_document(f"/organizations/{source_id}")).get("data")
        except ITGlueError as exc:
            if exc.status_code == 404:
                raise UserError("IT Glue has no organization with that ID") from exc
            raise
    if not isinstance(found, dict) or resource_id(found) != source_id:
        raise UserError("IT Glue returned a different organization than the one requested")
    return str(attr(attributes(found), "name", default="") or "")


@workflow(
    name="docs_migration_merge_source",
    description="Import one IT Glue organization's records into another mapped Bifrost organization, alongside its own (operator only).",
    category="Bifrost Docs Migration",
)
async def docs_migration_merge_source(source_organization_id: str, organization_id: str) -> dict[str, Any]:
    """Record the merge. Nothing is imported until the next run for that organization."""
    _require_migration_operator()
    source_id = str(source_organization_id or "").strip()
    target_id = str(organization_id or "").strip()
    if not source_id.isdecimal() or not target_id:
        raise UserError("An IT Glue organization ID and a Bifrost organization ID are required")
    await _require_idle()
    mappings = await integrations.list_mappings("IT Glue", scope="global")
    if mappings is None:
        raise UserError("The IT Glue Integration is not available")
    merges = await source_orgs.load_merges(tables)
    sources = source_orgs.current_sources(mappings, merges)
    if target_id not in sources:
        raise UserError("The Bifrost organization needs its own IT Glue mapping, and must not be merged into another organization itself")
    existing = merges.get(source_id)
    if existing is not None and str(existing["organization_id"]) != target_id:
        raise UserError("This IT Glue organization already imports into a different organization. Remove that merge first")
    if existing is not None:
        return {"organization_id": target_id, "source_organization_id": source_id, "changed": False}
    if source_id in sources[target_id]:
        raise UserError("This IT Glue organization is already the organization's own mapped source")
    owned = {
        str(getattr(mapping, "organization_id", "") or "") for mapping in mappings
        if str(getattr(mapping, "entity_id", "") or "") == source_id
    }
    if owned & {str(merge["organization_id"]) for merge in merges.values()}:
        raise UserError("Other IT Glue organizations are merged into this one. Move them first")
    # Copies already saved elsewhere would be left behind with no source keeping them current.
    imported = await tables.query(
        MAP_TABLE, where={"source_organization_id": source_id, "resource_type": "organization"}, limit=100
    )
    if any(str(_data(row).get("organization_id") or "") != target_id for row in imported.documents or []):
        raise UserError("This IT Glue organization was already imported into another organization. Remove those records first")
    name = await _source_name(target_id, source_id)
    await tables.upsert(
        source_orgs.MERGES_TABLE,
        source_id,
        {
            "organization_id": target_id,
            "source_organization_id": source_id,
            "source_organization_name": name,
            "merged_at": _now(),
        },
    )
    await _write_audit(
        target_id, "migration.source_merged", "An IT Glue organization now imports into this organization",
        entity_type="source_merge", entity_id=source_id, metadata={"source_organization_id": source_id},
    )
    return {
        "organization_id": target_id, "source_organization_id": source_id,
        "source_organization_name": name, "changed": True,
    }


@workflow(
    name="docs_migration_unmerge_source",
    description="Stop importing a merged IT Glue organization; the organization's next import removes its records (operator only).",
    category="Bifrost Docs Migration",
)
async def docs_migration_unmerge_source(source_organization_id: str) -> dict[str, Any]:
    """Remove the merge. The next run for that organization deletes the merged records."""
    _require_migration_operator()
    source_id = str(source_organization_id or "").strip()
    await _require_idle()
    merge = (await source_orgs.load_merges(tables)).get(source_id)
    if merge is None:
        raise UserError("This IT Glue organization is not merged into another organization")
    target_id = str(merge["organization_id"])
    await tables.delete_document(source_orgs.MERGES_TABLE, source_id)
    await _write_audit(
        target_id, "migration.source_unmerged", "An IT Glue organization no longer imports into this organization",
        entity_type="source_merge", entity_id=source_id, metadata={"source_organization_id": source_id},
    )
    return {"organization_id": target_id, "source_organization_id": source_id, "changed": True}
