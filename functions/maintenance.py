"""Administrator maintenance for stored Docs source payloads."""

from __future__ import annotations

import re
import time
from typing import Any

from bifrost import UserError, context, users, workflow

from modules.record_tables import tables
from modules import assets, docs_access
from modules.itglue_api import attributes, scrub_secrets
from modules.migration_core import (
    attr,
    hydrated_document_content_fingerprint,
    presentation_fingerprint,
    relationship_source_projection,
    stored_source_projection,
)

COMPACTABLE_TABLES = (
    "docs-documents",
    "docs-document-folders",
    "docs-password-folders",
    assets.ASSETS_TABLE,
    "docs-locations",
    "docs-flexible-asset-types",
    "docs-configuration-types",
    "docs-configuration-statuses",
    "docs-relationships",
    "docs-attachments",
)
_PAGE = 200


def _require_operator() -> None:
    if not docs_access.caller_is_provider(context):
        raise UserError("Maintenance is restricted to provider or platform administrators")


def compact_raw(table: str, raw: Any) -> Any:
    if table == "docs-relationships":
        return relationship_source_projection(raw, scrub_secrets) if isinstance(raw, dict) else raw
    if not isinstance(raw, dict):
        return raw
    return stored_source_projection(raw, scrub_secrets)


_LINK_ATTRIBUTE = re.compile(r"""\s(?:src|href)=("|')[^"']*\1""")
_IMAGE_TAG = re.compile(r"<img\b[^>]*>", re.IGNORECASE)


def _without_links(html: Any) -> str:
    """Body text without what the sync rewrites: image tags (managed or appended) and link targets."""
    text = _IMAGE_TAG.sub("", html if isinstance(html, str) else "")
    return re.sub(r"\s+", " ", _LINK_ATTRIBUTE.sub("", text)).strip()


def _source_bodies(raw: dict[str, Any]) -> set[str]:
    """Body HTML the sync could have written from a stored (unslimmed) source."""
    sections = [attributes(item) for item in raw.get("_sections") or [] if isinstance(item, dict)]
    attrs = attributes(raw)
    bodies = {""}
    for field in ("content", "rendered_content"):
        joined = "\n".join(str(attr(item, field, default="") or "") for item in sections)
        value = joined or attr(attrs, field)
        if isinstance(value, str):
            bodies.add(_without_links(value))
    return bodies


def _sync_written_body(data: dict[str, Any], raw: dict[str, Any]) -> bool:
    """True when ``content`` is still what the sync wrote rather than a local edit.

    Every edit path writes ``content`` and ``rendered_content`` identically, so a
    difference proves a synced body. Otherwise compare with the source body,
    ignoring link targets the sync rewrites to managed images.
    """
    content, rendered = data.get("content"), data.get("rendered_content")
    if isinstance(content, str) and isinstance(rendered, str) and content != rendered:
        return True
    return _without_links(content) in _source_bodies(raw)


def compact_row(table: str, data: dict[str, Any]) -> dict[str, Any]:
    """Changes that slim one stored row; fingerprints are taken before the source is slimmed."""
    raw = data.get("raw")
    changes: dict[str, Any] = {}
    if table == "docs-documents":
        if isinstance(raw, dict) and data.get("source_system") == "itglue":
            if not data.get("source_content_fingerprint"):
                changes["source_content_fingerprint"] = hydrated_document_content_fingerprint(raw)
            if "presentation_fingerprint" not in data and _sync_written_body(data, raw):
                changes["presentation_fingerprint"] = presentation_fingerprint(data.get("content"))
        if data.get("rendered_content") is not None:
            changes["rendered_content"] = None
    compacted = compact_raw(table, raw)
    if compacted != raw:
        changes["raw"] = compacted
    return changes


@workflow(
    name="docs_compact_stored_sources",
    description="Slim stored IT Glue source payloads to metadata and drop duplicate document bodies, resumably.",
    category="Bifrost Docs Migration",
)
async def docs_compact_stored_sources(table: str | None = None, after_id: str = "", budget_seconds: int = 240, dry_run: bool = False) -> dict[str, Any]:
    """Process tables in order from a cursor until the time budget ends; call again with the returned cursor."""
    _require_operator()
    await assets.require_ready()
    if not dry_run:
        active = await tables.query("docs-migration-runs", where={"status": {"in": ["queued", "running"]}}, limit=1)
        if list(active.documents or []):
            raise UserError("A migration run is active; compact stored sources after it finishes")
    if table is not None and table not in COMPACTABLE_TABLES:
        raise UserError("Unsupported table")
    deadline = time.monotonic() + max(10, min(int(budget_seconds), 1500))
    order = list(COMPACTABLE_TABLES)
    index = order.index(table) if table else 0
    cursor = after_id or ""
    scanned = changed = 0
    while index < len(order):
        name = order[index]
        page = await tables.query(name, after_document_id=cursor, limit=_PAGE, skip_count=True)
        rows = list(page.documents or [])
        for row in rows:
            scanned += 1
            data = row.data if isinstance(row.data, dict) else {}
            changes = compact_row(name, data)
            if changes:
                changed += 1
                if not dry_run:
                    await tables.update(name, str(row.id), changes, scope=data.get("organization_id") or None)
        if len(rows) < _PAGE:
            index += 1
            cursor = ""
        else:
            cursor = str(rows[-1].id)
        if time.monotonic() >= deadline:
            break
    done = index >= len(order)
    return {
        "done": done,
        "next_table": None if done else order[index],
        "next_after_id": None if done else cursor,
        "scanned": scanned,
        "changed": changed,
        "dry_run": dry_run,
    }


@workflow(
    name="docs_backfill_audit_actor_names",
    description="Record display names on Docs audit events that only carry a user ID.",
    category="Bifrost Docs Migration",
)
async def docs_backfill_audit_actor_names(after_id: str = "", budget_seconds: int = 240) -> dict[str, Any]:
    _require_operator()
    deadline = time.monotonic() + max(10, min(int(budget_seconds), 1500))
    names: dict[str, str | None] = {}
    cursor = after_id or ""
    scanned = changed = 0
    while time.monotonic() < deadline:
        page = await tables.query("docs-audit-events", after_document_id=cursor, limit=_PAGE, skip_count=True)
        rows = list(page.documents or [])
        for row in rows:
            scanned += 1
            data = row.data if isinstance(row.data, dict) else {}
            actor = str(data.get("actor") or "")
            if data.get("actor_name") or len(actor) != 36:
                continue
            if actor not in names:
                try:
                    user = await users.get(actor)
                except Exception:
                    user = None
                names[actor] = (getattr(user, "name", None) or getattr(user, "email", None)) if user else None
            if names[actor]:
                changed += 1
                await tables.update("docs-audit-events", str(row.id), {"actor_name": names[actor]}, scope=data.get("organization_id") or None)
        if len(rows) < _PAGE:
            return {"done": True, "scanned": scanned, "changed": changed, "next_after_id": None}
        cursor = str(rows[-1].id)
    return {"done": False, "scanned": scanned, "changed": changed, "next_after_id": cursor}
