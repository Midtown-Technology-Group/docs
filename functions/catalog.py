"""Tenant-safe catalog reads exposed to the Bifrost Documentation Agent."""

from __future__ import annotations

import asyncio

from typing import Any
from urllib.parse import quote

from bifrost import UserError, context, organizations, tool, workflow

from modules.record_tables import tables
from modules import assets, docs_access
from modules.docs_access import allowed_types, caller_is_docs_admin, is_unrestricted, type_allowed


def _caller_org_id() -> str | None:
    value = getattr(context, "org_id", None)
    return str(value) if value else None


def _is_provider() -> bool:
    return docs_access.caller_is_provider(context)


def _row_data(row: Any) -> dict[str, Any]:
    value = getattr(row, "data", None)
    return value if isinstance(value, dict) else {}


def _organization_field(organization: Any, field: str, default: Any = None) -> Any:
    if isinstance(organization, dict):
        return organization.get(field, default)
    return getattr(organization, field, default)


@workflow(
    name="docs_list_organizations",
    description="Return the Docs organization scope that the authenticated caller may use.",
    category="Bifrost Docs",
)
async def docs_list_organizations() -> dict[str, Any]:
    """Return a trusted fixed scope for customers or an active provider directory."""
    caller_org_id = _caller_org_id()
    caller_organization = getattr(context, "organization", None)
    if not _is_provider():
        if not caller_org_id:
            return {"caller_mode": "missing", "own_organization_id": None, "organizations": []}
        caller_name = str(_organization_field(caller_organization, "name", "") or caller_org_id)
        return {
            "caller_mode": "fixed",
            "own_organization_id": caller_org_id,
            "organizations": [{"id": caller_org_id, "name": caller_name}],
        }

    choices = [
        {
            "id": str(_organization_field(organization, "id", "") or ""),
            "name": str(_organization_field(organization, "name", "") or _organization_field(organization, "id", "")),
        }
        for organization in await organizations.list()
        if bool(_organization_field(organization, "is_active", True))
        and str(_organization_field(organization, "id", "") or "")
    ]
    _, staff_orgs = await docs_access.staff_scope()
    if staff_orgs is not None:
        choices = [choice for choice in choices if choice["id"] in staff_orgs]
    choices.sort(key=lambda organization: (organization["name"].casefold(), organization["id"]))
    return {
        "caller_mode": "picker",
        "own_organization_id": caller_org_id,
        "organizations": choices,
    }


@tool(
    name="docs_search_catalog",
    description="Search authorized Bifrost Docs documents, configurations, locations, domains, SSL certificates, flexible assets, racks, rack equipment, and password metadata without revealing secrets.",
)
async def docs_search_catalog(
    query: str,
    organization_id: str | None = None,
    limit_per_type: int = 10,
) -> dict[str, Any]:
    """Return bounded, attributable catalog matches for agent answers."""
    await assets.require_ready()
    text = (query or "").strip()
    if len(text) < 2:
        raise UserError("Search query must contain at least two characters")
    if limit_per_type < 1 or limit_per_type > 50:
        raise UserError("limit_per_type must be between 1 and 50")
    caller_org_id = _caller_org_id()
    target_org_id = organization_id or caller_org_id
    if not _is_provider():
        if not caller_org_id:
            raise UserError("No organization is available for this search")
        if target_org_id != caller_org_id:
            raise UserError("You can search only your own organization")
        target_org_id = caller_org_id
    if not target_org_id:
        raise UserError("organization_id is required for provider-wide searches")

    specs = (
        ("document", "docs-documents", "name", "content"),
        ("location", "docs-locations", "name", "city"),
        ("flexible_asset", assets.ASSETS_TABLE, "name", "integration_card_search", "flexible-assets"),
        ("password_metadata", "docs-passwords", "name", "username"),
        ("domain", "docs-domains", "name", "registrar_name"),
        ("ssl_certificate", "docs-ssl-certificates", "name", "host", None),
        ("rack", "docs-racks", "name", "room", None),
        ("rack_device", "docs-rack-devices", "name", "serial_number", None),
    )
    destination_routes = {
        "document": "documents",
        "location": "locations",
        "flexible_asset": "flexible-assets",
        "password_metadata": "passwords",
        "domain": "domains",
        "ssl_certificate": "ssl-certificates",
        "rack": "racks",
        "rack_device": "rack-devices",
    }
    # Workflows bypass row policies, so restricted rows are excluded here
    # unless the caller is a Docs Administrator.
    include_restricted = await caller_is_docs_admin()
    granted = await allowed_types(target_org_id)
    type_keys = {"document": "documents", "location": "locations", "flexible_asset": "flexible-assets", "password_metadata": "passwords", "domain": "domains", "ssl_certificate": "ssl-certificates", "rack": "racks", "rack_device": "racks"}
    restricted_tables = {"docs-documents", "docs-passwords", assets.ASSETS_TABLE, "docs-domains", "docs-ssl-certificates"}
    results: list[dict[str, Any]] = []
    specs = tuple(item if len(item) == 5 else (*item, None) for item in specs)
    for resource_type, table_name, name_field, secondary_field, asset_kind in specs:
        if resource_type != "flexible_asset" and not type_allowed(granted, type_keys[resource_type]):
            continue
        seen: set[str] = set()
        filters = [name_field] + ([secondary_field] if secondary_field else [])
        for field in filters:
            if len(seen) >= limit_per_type:
                break
            page = await tables.query(
                table_name,
                where={
                    "organization_id": target_org_id,
                    field: {"contains": text},
                    **(assets.asset_where(asset_kind) if asset_kind else {}),
                    **({} if include_restricted or table_name not in restricted_tables else {"restricted": False}),
                },
                order_by="updated_at",
                order_dir="desc",
                limit=limit_per_type,
                skip_count=True,
            )
            for row in page.documents:
                row_id = str(row.id)
                if row_id in seen:
                    continue
                seen.add(row_id)
                data = _row_data(row)
                if resource_type == "flexible_asset" and not type_allowed(granted, "flexible-assets", str(data.get("flexible_asset_type_id") or "")):
                    continue
                summary = str(data.get(secondary_field or "") or "")[:200]
                if resource_type == "document":
                    summary = str(data.get("content") or "")[:500]
                elif resource_type == "flexible_asset":
                    lines = str(data.get("integration_card_search") or "").splitlines()
                    summary = next((line[:200] for line in lines if text.casefold() in line.casefold()), "")
                results.append(
                    {
                        "resource_type": resource_type,
                        "id": row_id,
                        "organization_id": data.get("organization_id"),
                        # The Solution owns this App slug and its scoped record routes.
                        # Return the destination, never an imported source/content URL.
                        "url": f"/apps/bifrost-docs/org/{quote(target_org_id, safe='')}/{destination_routes[resource_type]}/{quote(row_id, safe='')}",
                        "name": data.get("name") or "(unnamed)",
                        "summary": summary,
                        "source_id": data.get("source_id"),
                        "updated_at": getattr(row, "updated_at", None),
                    }
                )
                if len(seen) >= limit_per_type:
                    break
    return {
        "query": text,
        "organization_id": target_org_id,
        "results": results,
        "result_count": len(results),
        "secrets_included": False,
    }


_INDEX_PAGE_SIZE = 1000
_INDEX_MAX_ROWS = 20_000


def _text(value: Any) -> str:
    return value.strip() if isinstance(value, str) else ""


async def _index_rows(table_name: str, organization_id: str, extra_where: dict[str, Any] | None = None) -> list[Any]:
    rows: list[Any] = []
    offset = 0
    while True:
        page = await tables.query(
            table_name,
            where={"organization_id": organization_id, **(extra_where or {})},
            order_by="name",
            order_dir="asc",
            limit=_INDEX_PAGE_SIZE,
            offset=offset,
            skip_count=True,
        )
        batch = list(page.documents or [])
        rows.extend(batch)
        if len(batch) < _INDEX_PAGE_SIZE:
            return rows
        offset += len(batch)
        if offset >= _INDEX_MAX_ROWS:
            raise UserError(f"{table_name} exceeds the {_INDEX_MAX_ROWS}-row navigation bound")


@workflow(
    name="docs_document_index",
    description="Return the lightweight document tree (folder and document titles) that the caller may read.",
    category="Bifrost Docs",
)
async def docs_document_index(organization_id: str | None = None) -> dict[str, Any]:
    """Navigation index without bodies or imported payloads.

    Workflows run with Full Access, so organization scope and restricted rows
    are enforced here: restricted folders and documents appear only for Docs
    Administrators. Only title-level fields are returned.
    """
    caller_org_id = _caller_org_id()
    target_org_id = _text(organization_id) or caller_org_id
    if not _is_provider():
        if not caller_org_id:
            raise UserError("No organization is available for this document index")
        if target_org_id != caller_org_id:
            raise UserError("You can browse only your own organization")
    if not target_org_id:
        raise UserError("organization_id is required")

    include_restricted = await caller_is_docs_admin()
    if not type_allowed(await allowed_types(target_org_id), "documents"):
        return {"organization_id": target_org_id, "folders": [], "documents": []}
    # Both reads are independent; archived documents never leave the database.
    folder_rows, document_rows = await asyncio.gather(
        _index_rows("docs-document-folders", target_org_id),
        _index_rows("docs-documents", target_org_id, {"archived": {"ne": True}}),
    )
    folders = []
    for row in folder_rows:
        data = _row_data(row)
        if data.get("organization_id") != target_org_id or (not include_restricted and not is_unrestricted(data)):
            continue
        folders.append({
            "id": str(row.id),
            "name": _text(data.get("name")) or str(row.id),
            "parent_id": _text(data.get("parent_id")),
            **({"icon": _text(data.get("icon"))} if data.get("icon") else {}),
            "source_system": _text(data.get("source_system")).lower() or None,
            "restricted": data.get("restricted") is True,
        })
    documents = []
    for row in document_rows:
        data = _row_data(row)
        if data.get("organization_id") != target_org_id or data.get("archived") is True:
            continue
        if not include_restricted and not is_unrestricted(data):
            continue
        documents.append({
            "id": str(row.id),
            "name": _text(data.get("name")) or "Untitled document",
            "folder_id": _text(data.get("folder_id")),
            "source_system": _text(data.get("source_system")).lower() or None,
            "status": _text(data.get("status")).lower() or None,
            "restricted": data.get("restricted") is True,
            "updated_at": data.get("source_updated_at") or getattr(row, "updated_at", None),
        })
    return {"organization_id": target_org_id, "folders": folders, "documents": documents}
