"""Organization dashboard tiles: the one way to write ``docs-dash-tiles``.

A tile is a small status card on an organization's home page, owned by one
*source* (a workflow, integration or agent). Each source keeps at most one tile
per organization; writing again replaces it. See ``docs/DASH_TILES.md``.

    from modules import dash_tiles

    await dash_tiles.put(org_id, "halo.open-tickets", title="Open tickets",
                         status="warning", value="12 open", detail="3 past SLA",
                         link="https://halo.example.com/...", stale_after_hours=2)

``build`` validates and normalizes without writing, so it is what tests use.
"""

from __future__ import annotations

import re
import uuid
from datetime import datetime, timezone
from typing import Any

from bifrost import UserError

from modules.record_tables import tables

TABLE = "docs-dash-tiles"
STATUSES = ("ok", "warning", "critical", "unknown")
MAX_HTML_BYTES = 32_000
MAX_TEXT = {"title": 60, "value": 40, "message": 160, "detail": 120}
SOURCE_KEY = re.compile(r"^[a-z0-9][a-z0-9._-]{1,63}$")
DEFAULT_STALE_HOURS = 24
_NAMESPACE = uuid.UUID("6f0f6a43-35a4-4c55-9d6b-5c3e2f1d0a11")


def tile_id(organization_id: str, source_key: str) -> str:
    """Stable row id: one tile per (organization, source)."""
    return str(uuid.uuid5(_NAMESPACE, f"{organization_id}:{source_key}"))


def _text(name: str, value: Any) -> str:
    text = " ".join(str(value or "").split())
    limit = MAX_TEXT[name]
    return text if len(text) <= limit else text[: limit - 1].rstrip() + "…"


def _link(value: Any) -> str:
    link = str(value or "").strip()
    if not link or link.startswith("/") and not link.startswith("//") or link.startswith("https://"):
        return link
    raise UserError("Tile link must be an app path starting with / or an https:// URL")


def build(organization_id: str, source_key: str, *, title: str, status: str = "ok", value: str = "",
          message: str = "", detail: str = "", html: str = "", link: str = "", type_key: str = "",
          restricted: bool = False, stale_after_hours: int = DEFAULT_STALE_HOURS, sort: int = 100,
          at: datetime | None = None) -> dict[str, Any]:
    """Validate and normalize a tile row. Raises ``UserError`` on bad input."""
    org = str(organization_id or "").strip()
    key = str(source_key or "").strip()
    if not org:
        raise UserError("Tile needs an organization")
    if not SOURCE_KEY.match(key):
        raise UserError("Tile source_key must be 2-64 lowercase letters, digits, dots, dashes or underscores")
    if not _text("title", title):
        raise UserError("Tile needs a title")
    if status not in STATUSES:
        raise UserError(f"Tile status must be one of {', '.join(STATUSES)}")
    body = str(html or "")
    if len(body.encode()) > MAX_HTML_BYTES:
        raise UserError(f"Tile html is limited to {MAX_HTML_BYTES // 1000} KB")
    return {
        "organization_id": org,
        "source_key": key,
        "type_key": str(type_key or "").strip(),
        "restricted": bool(restricted),
        "title": _text("title", title),
        "status": status,
        "value": _text("value", value),
        "message": _text("message", message),
        "detail": _text("detail", detail),
        "html": body,
        "link": _link(link),
        "updated_at": (at or datetime.now(timezone.utc)).isoformat(),
        "stale_after_hours": max(1, int(stale_after_hours)),
        "sort": int(sort),
    }


async def put(organization_id: str, source_key: str, **fields: Any) -> str:
    """Create or replace this source's tile for the organization. Returns the row id."""
    row = build(organization_id, source_key, **fields)
    row_id = tile_id(row["organization_id"], row["source_key"])
    await tables.upsert(TABLE, row_id, row)
    return row_id


async def remove(organization_id: str, source_key: str) -> bool:
    """Delete this source's tile for the organization, if there is one."""
    row_id = tile_id(str(organization_id or "").strip(), str(source_key or "").strip())
    if await tables.get(TABLE, row_id) is None:
        return False
    await tables.delete_document(TABLE, row_id)
    return True
