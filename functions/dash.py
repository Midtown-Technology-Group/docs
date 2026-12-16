"""Workflow entry points for dashboard tiles, for callers outside this solution.

Code inside the solution imports ``modules.dash_tiles`` directly. Other
workflows, integrations and agents call these. See ``docs/DASH_TILES.md``.
"""

from __future__ import annotations

from typing import Any

from bifrost import workflow

from modules import dash_tiles, docs_access


@workflow(name="docs_dash_tile_put", description="Create or replace one source's dashboard tile on an organization's home page.",
          category="Bifrost Docs")
async def docs_dash_tile_put(organization_id: str, source_key: str, title: str, status: str = "ok", value: str = "",
                             message: str = "", detail: str = "", html: str = "", link: str = "", type_key: str = "",
                             restricted: bool = False, stale_after_hours: int = dash_tiles.DEFAULT_STALE_HOURS,
                             sort: int = 100) -> dict[str, Any]:
    await docs_access.require_provider_admin("Writing a dashboard tile")
    row_id = await dash_tiles.put(organization_id, source_key, title=title, status=status, value=value, message=message,
                                  detail=detail, html=html, link=link, type_key=type_key, restricted=restricted,
                                  stale_after_hours=stale_after_hours, sort=sort)
    return {"id": row_id}


@workflow(name="docs_dash_tile_remove", description="Remove one source's dashboard tile from an organization's home page.",
          category="Bifrost Docs")
async def docs_dash_tile_remove(organization_id: str, source_key: str) -> dict[str, Any]:
    await docs_access.require_provider_admin("Removing a dashboard tile")
    return {"removed": await dash_tiles.remove(organization_id, source_key)}
