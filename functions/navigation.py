"""One editable installation layout. Navigation never grants access to a record."""
from __future__ import annotations

from bifrost import UserError, workflow

from modules.record_tables import tables
from modules import assets, docs_access

TABLE = "docs-navigation"
LAYOUT = "main"
DEDICATED = {"passwords", "locations", "documents", "domains", "ssl-certificates", "racks"}


async def seed_navigation(type_ids: list[str]) -> None:
    # A saved empty layout is intentional. Never recreate sections on app load.
    if await tables.get(TABLE, LAYOUT) is not None:
        return
    await tables.insert(TABLE, {
        "sections": [
            {"id": "core", "name": "Core", "items": [
                "passwords", "locations", "documents", f"asset:{assets.CONFIGURATION_TYPE_ID}", "domains", "ssl-certificates", "racks",
            ]},
            {"id": "custom", "name": "Custom Assets", "items": [
                f"asset:{key}" for key in type_ids if key != assets.CONFIGURATION_TYPE_ID
            ]},
        ],
        "unsectioned": [], "default_section_id": "custom",
    }, id=LAYOUT)


def _layout(sections: list, unsectioned: list, default: str) -> dict:
    if not isinstance(sections, list) or not isinstance(unsectioned, list):
        raise UserError("Expected a list of sections and unsectioned items.")
    seen = set()
    ids = set()

    def items(values):
        if not isinstance(values, list):
            raise UserError("Each section needs a list of items.")
        for key in values:
            if not isinstance(key, str) or (key not in DEDICATED and not (key.startswith("asset:") and key[6:].strip())):
                raise UserError("Unknown navigation item.")
            if key in seen:
                raise UserError("Each navigation item can appear only once.")
            seen.add(key)
        return values

    result = []
    for section in sections:
        if not isinstance(section, dict):
            raise UserError("Invalid navigation section.")
        key, name = section.get("id"), section.get("name")
        if not isinstance(key, str) or not key.strip() or key in ids:
            raise UserError("Every section needs a unique ID.")
        if not isinstance(name, str) or not name.strip():
            raise UserError("Every section needs a name.")
        ids.add(key)
        result.append({"id": key, "name": name.strip(), "items": items(section.get("items"))})
    return {"sections": result, "unsectioned": items(unsectioned), "default_section_id": default if default in ids else ""}


@workflow(name="docs_navigation", description="Read the shared Docs sidebar layout.", category="Bifrost Docs")
async def docs_navigation() -> dict:
    await docs_access.require_docs_user()
    await assets.require_ready()
    row = await tables.get(TABLE, LAYOUT)
    layout = row.data if row else {"sections": [], "unsectioned": [], "default_section_id": ""}
    return {**layout, "can_edit": docs_access.caller_is_provider() and await docs_access.caller_is_docs_admin()}


@workflow(name="docs_save_navigation", description="Save the shared Docs sidebar layout.", category="Bifrost Docs")
async def docs_save_navigation(sections: list[dict], unsectioned: list[str]) -> dict:
    await docs_access.require_provider_admin("Editing navigation")
    await assets.require_ready()
    row = await tables.get(TABLE, LAYOUT)
    layout = _layout(sections, unsectioned, row.data.get("default_section_id", "") if row else "")
    await tables.upsert(TABLE, LAYOUT, layout)
    return {**layout, "can_edit": True}
