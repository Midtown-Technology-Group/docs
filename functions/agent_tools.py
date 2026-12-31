"""Tools for the provider-only Bifrost Docs Staff Agent.

Broad find / view / edit / archive operations across every organization, so an
agent can do bulk clean-up ("standardize these names", "find legacy records to
archive"). Each tool refuses callers outside the provider organization and
applies the same checks as the app: staff limits, record-type access,
restriction, and the Editor role for changes. Edits go through the revisioned
workflows, so every change can be restored from History. Secret values are
never returned.
"""

from __future__ import annotations

import re
from typing import Any
from urllib.parse import quote

from bifrost import UserError, context, organizations, tool

from modules.record_tables import tables
from functions.document_mutations import docs_bulk_archive_documents, docs_update_document
from functions.revisions import EDITABLE_KINDS, _audit, _authorized_record, docs_update_record
from modules import assets, docs_access, revisions
from modules.document_metadata import METADATA_FIELDS

# kind -> (table, summary fields returned by find)
KINDS: dict[str, tuple[str, tuple[str, ...]]] = {
    "documents": ("docs-documents", ("status", "folder_id", *METADATA_FIELDS)),
    "passwords": ("docs-passwords", ("username", "url", "category_name", "has_password", "has_totp")),  # the password's url is returned as "website"
    "configurations": (assets.ASSETS_TABLE, ("hostname", "configuration_type_name", "configuration_status_name", "manufacturer_name", "model_name", "serial_number", "warranty_expires_at")),
    "locations": ("docs-locations", ("city", "region", "country")),
    "domains": ("docs-domains", ("registrar_name", "expires_on")),
    "ssl-certificates": ("docs-ssl-certificates", ("host", "issued_by", "valid_until")),
    "flexible-assets": (assets.ASSETS_TABLE, ("flexible_asset_type_id",)),
}
_HIDDEN = {"raw", "secret_algorithm", "secret_key_version", "secret_nonce", "secret_ciphertext", "secret_fields", "rendered_content", "source_refs", "interfaces", "certificate"}
_MAX_FIND = 200
_MAX_BATCH = 50
_MAX_ARCHIVE = 100
_MAX_CONTENT = 60_000


def _data(row: Any) -> dict[str, Any]:
    data = getattr(row, "data", None)
    return dict(data) if isinstance(data, dict) else {}


def _field(item: Any, name: str) -> Any:
    return item.get(name) if isinstance(item, dict) else getattr(item, name, None)


def _asset_value(kind: str, data: dict[str, Any], field: str) -> Any:
    if kind == "configurations":
        traits = data.get("traits")
        if isinstance(traits, dict) and field in assets.CONFIGURATION_FIELDS:
            return traits.get(field)
    return data.get(field)


async def _require_provider_staff() -> None:
    if not docs_access.caller_is_provider(context):
        raise UserError("The Docs Staff Agent is available to provider staff only")
    await docs_access.require_docs_user("Using the Docs Staff Agent")


def _kind(kind: str) -> tuple[str, tuple[str, ...]]:
    if kind not in KINDS:
        raise UserError(f"kind must be one of: {', '.join(KINDS)}")
    return KINDS[kind]


def _url(kind: str, organization_id: str, record_id: str) -> str:
    return f"/apps/bifrost-docs/org/{quote(organization_id, safe='')}/{kind}/{quote(record_id, safe='')}"


def _plain(html: str) -> str:
    return re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", html or "")).strip()


async def _organization_names() -> dict[str, str]:
    return {str(_field(org, "id")): str(_field(org, "name") or _field(org, "id")) for org in await organizations.list() or [] if _field(org, "id")}


@tool(name="docs_agent_list_organizations", description="List the organizations (customers and the provider) whose documentation the caller may work on, with their IDs.")
async def docs_agent_list_organizations() -> dict[str, Any]:
    await _require_provider_staff()
    _, staff_orgs = await docs_access.staff_scope()
    found = [{"id": str(_field(org, "id")), "name": str(_field(org, "name") or ""), "is_provider": bool(_field(org, "is_provider"))}
             for org in await organizations.list() or []
             if _field(org, "id") and _field(org, "is_active") is not False and (staff_orgs is None or str(_field(org, "id")) in staff_orgs)]
    found.sort(key=lambda org: org["name"].casefold())
    return {"organizations": found, "count": len(found)}


@tool(name="docs_agent_find_records", description=(
    "Find Docs records of one kind (documents, passwords, configurations, locations, domains, ssl-certificates, flexible-assets) "
    "across all organizations or one, filtered by name, archive state or custom asset type. Returns metadata, excerpts and last-updated "
    "times (never password values), paged by offset. Use it to audit, find duplicates or naming inconsistencies, and spot legacy items."))
async def docs_agent_find_records(kind: str, organization_id: str | None = None, name_contains: str | None = None, archived: bool | None = False,
                                  flexible_asset_type_id: str | None = None, limit: int = 100, offset: int = 0) -> dict[str, Any]:
    await _require_provider_staff()
    table, summary_fields = _kind(kind)
    if kind in assets.KINDS:
        await assets.require_ready()
    limit = max(1, min(int(limit or 100), _MAX_FIND))
    offset = max(0, int(offset or 0))
    staff_types, staff_orgs = await docs_access.staff_scope()
    if kind == "configurations" and not docs_access.type_allowed(
        staff_types, "flexible-assets", assets.CONFIGURATION_TYPE_ID
    ):
        raise UserError("Your access does not include this kind of record")
    if kind not in assets.KINDS and not docs_access.type_allowed(staff_types, kind):
        raise UserError("Your access does not include this kind of record")
    where: dict[str, Any] = {}
    target = str(organization_id or "").strip()
    if target:
        if staff_orgs is not None and target not in staff_orgs:
            raise UserError("Your access does not include this organization")
        where["organization_id"] = target
    if name_contains and name_contains.strip():
        where["name"] = {"contains": name_contains.strip()}
    if archived is not None:
        where["archived"] = bool(archived)
    if flexible_asset_type_id:
        where["flexible_asset_type_id"] = str(flexible_asset_type_id)
    if kind in assets.KINDS:
        where.update(assets.asset_where(kind))
    include_restricted = await docs_access.caller_is_docs_admin()
    page = await tables.query(table, where=where or None, order_by="name", order_dir="asc", limit=limit, offset=offset)
    names = await _organization_names()
    items = []
    for row in page.documents or []:
        data = _data(row)
        org_id = str(data.get("organization_id") or "")
        if staff_orgs is not None and org_id not in staff_orgs:
            continue
        if kind in assets.KINDS and not docs_access.type_allowed(
            staff_types, "flexible-assets", str(data.get("flexible_asset_type_id") or "")
        ):
            continue
        if not assets.matches_kind(kind, data):
            continue
        if not include_restricted and (kind in assets.KINDS or "restricted" in data) and not docs_access.is_unrestricted(data):
            continue
        item = {"id": str(row.id), "organization_id": org_id, "organization_name": names.get(org_id, org_id), "name": data.get("name"),
                "archived": bool(data.get("archived")), "restricted": bool(data.get("restricted")), "source_system": data.get("source_system"),
                "source_updated_at": data.get("source_updated_at"), "updated_at": str(getattr(row, "updated_at", "") or "") or None,
                "url": _url(kind, org_id, str(row.id))}
        item.update({("website" if field == "url" else field): _asset_value(kind, data, field) for field in summary_fields})
        if kind == "documents":
            text = _plain(str(data.get("content") or ""))
            item.update(excerpt=text[:240], content_chars=len(text))
        items.append(item)
    total = getattr(page, "total", None)
    fetched = len(page.documents or [])
    more = fetched == limit and (total is None or offset + fetched < total)
    return {"kind": kind, "total": total, "offset": offset, "returned": len(items), "next_offset": offset + fetched if more else None, "items": items}


@tool(name="docs_agent_get_record", description="Read one Docs record in full (document content as HTML, record fields, custom asset fields); password values are never included.")
async def docs_agent_get_record(kind: str, record_id: str) -> dict[str, Any]:
    await _require_provider_staff()
    _kind(kind)
    if kind in assets.KINDS:
        await assets.require_ready()
    row_id, data, org_id = await _authorized_record(kind, record_id, write=False)
    record = {key: value for key, value in data.items() if key not in _HIDDEN}
    if kind == "configurations" and isinstance(data.get("traits"), dict):
        record.update({key: data["traits"].get(key) for key in assets.CONFIGURATION_FIELDS if key in data["traits"]})
    if kind == "documents":
        content = str(record.get("content") or "")
        record["content"] = content[:_MAX_CONTENT]
        record["content_truncated"] = len(content) > _MAX_CONTENT
    names = await _organization_names()
    return {"kind": kind, "id": row_id, "organization_name": names.get(org_id, org_id), "url": _url(kind, org_id, row_id), "record": record,
            "editable_fields": [f for f in revisions.tracked(kind)[1] if f not in revisions.SECRET_FIELDS]}


@tool(name="docs_agent_update_records", description=(
    "Edit up to 50 records of one kind in one call, e.g. to rename or standardize them. Each change is {record_id, values}; documents accept "
    "name, content (HTML), folder_id, version_label, owner, last_reviewed_at and next_review_at (YYYY-MM-DD); other kinds accept the editable_fields from docs_agent_get_record (never password values). "
    "Every change keeps a restorable revision. Confirm bulk changes with the user before calling."))
async def docs_agent_update_records(kind: str, changes: list[dict[str, Any]]) -> dict[str, Any]:
    await _require_provider_staff()
    _kind(kind)
    if kind in assets.KINDS:
        await assets.require_ready()
    await docs_access.require_editor("Editing records")
    if kind != "documents" and kind not in EDITABLE_KINDS:
        raise UserError("This kind of record cannot be edited here")
    if not isinstance(changes, list) or not changes:
        raise UserError("changes must be a non-empty list of {record_id, values}")
    if len(changes) > _MAX_BATCH:
        raise UserError(f"Send at most {_MAX_BATCH} changes per call")
    results = []
    for change in changes:
        record_id = str(_field(change, "record_id") or "").strip()
        values = _field(change, "values")
        try:
            if not record_id or not isinstance(values, dict) or not values:
                raise UserError("Each change needs a record_id and a non-empty values object")
            if kind == "documents":
                unknown = sorted(set(values) - {"name", "content", "folder_id", *METADATA_FIELDS})
                if unknown:
                    raise UserError(f"These document fields cannot be edited: {', '.join(unknown)}")
                arguments: dict[str, Any] = {}
                if "name" in values:
                    arguments["title"] = values["name"]
                if "content" in values:
                    arguments["content"] = values["content"]
                if "folder_id" in values:
                    arguments["folder_id"] = values["folder_id"]
                details = {key: values[key] for key in METADATA_FIELDS if key in values}
                if details:
                    arguments["metadata"] = details
                await docs_update_document(record_id, **arguments)
                results.append({"record_id": record_id, "status": "updated", "changed": sorted(values)})
            else:
                outcome = await docs_update_record(kind, record_id, values)
                results.append({"record_id": record_id, "status": "updated" if outcome.get("changed") else "unchanged", "changed": outcome.get("changed", [])})
        except UserError as failure:
            results.append({"record_id": record_id, "status": "failed", "error": str(failure)})
    return {"kind": kind, "updated": sum(r["status"] == "updated" for r in results), "failed": sum(r["status"] == "failed" for r in results), "results": results}


@tool(name="docs_agent_set_archived", description=(
    "Archive (or restore with archived=false) up to 100 records of one kind. Archived records leave lists, search and the agent's knowledge but "
    "keep their content and history. Confirm with the user before archiving."))
async def docs_agent_set_archived(kind: str, record_ids: list[str], archived: bool = True) -> dict[str, Any]:
    await _require_provider_staff()
    table, _ = _kind(kind)
    if kind in assets.KINDS:
        await assets.require_ready()
    await docs_access.require_editor("Archiving records")
    ids = list(dict.fromkeys(str(value).strip() for value in record_ids or [] if str(value).strip()))
    if not ids:
        raise UserError("record_ids is required")
    if len(ids) > _MAX_ARCHIVE:
        raise UserError(f"Send at most {_MAX_ARCHIVE} records per call")
    if kind == "documents":
        result = await docs_bulk_archive_documents(ids, archived)
        return {"kind": kind, "archived": bool(archived), **result}
    target = bool(archived)
    changed, unchanged, failed = [], [], []
    for record_id in ids:
        try:
            row_id, data, org_id = await _authorized_record(kind, record_id, write=True)
            if bool(data.get("archived")) == target:
                unchanged.append(row_id)
                continue
            await tables.update(table, row_id, {"archived": target}, scope=org_id)
            await _audit(org_id, "record.archived" if target else "record.restored", row_id, kind,
                         f"{'Archived' if target else 'Restored'} {data.get('name') or 'a record'}", {"via": "agent"})
            changed.append(row_id)
        except UserError as failure:
            failed.append({"record_id": record_id, "error": str(failure)})
    return {"kind": kind, "archived": target, "changed": changed, "unchanged": unchanged, "failed": failed}
