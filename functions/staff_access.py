"""Limits for individual provider staff: which record types and organizations they see.

Staff are unlimited by default. A provider Docs Administrator can limit a Reader
or Editor to some record types, some organizations, or both. Docs
Administrators are never limited. Rows live in ``docs-staff-access`` (scoped to
the provider organization):

- ``types_limited`` / ``orgs_limited`` marker rows say a dimension is limited,
  so an empty selection means "none" rather than "everything";
- ``type`` / ``org`` rows hold the allowed values;
- ``path`` rows hold the managed-file prefixes those values unlock, for the
  file policies (``docs_staff_file_paths``). They are recomputed when limits
  change and daily, so organizations added later are covered.

Table and file policies read these rows through the ``docs_staff_*`` claims;
workflows use ``modules.docs_access.staff_scope``.
"""

from __future__ import annotations

import asyncio
from typing import Any

from bifrost import UserError, context, organizations, roles, users, workflow

from modules.record_tables import tables
from modules import assets, docs_access
from modules.docs_access import ADMIN_ROLE, EDITOR_ROLE, READER_ROLE, STAFF_TABLE, grant_file_segment
from modules.migration_core import stable_id

_CONCURRENCY = 20


def _field(item: Any, name: str) -> Any:
    return item.get(name) if isinstance(item, dict) else getattr(item, name, None)


def _provider_org_id() -> str:
    org_id = str(getattr(context, "org_id", "") or "").strip()
    if not org_id:
        raise UserError("No provider organization is available")
    return org_id


async def _require_staff_admin(action: str) -> str:
    await docs_access.require_provider_admin(action, context)
    await assets.require_ready()
    return _provider_org_id()


def _valid_type_key(key: str) -> bool:
    if key in docs_access.CORE_TYPES or key == docs_access.ALL_ASSETS:
        return True
    parts = key.split("-")
    return len(key) == 36 and len(parts) == 5  # a custom asset type ID


async def _rows(org_id: str | None, user_id: str | None = None) -> list[Any]:
    where: dict[str, Any] = {"organization_id": org_id} if org_id else {}
    if user_id:
        where["user_id"] = user_id
    rows: list[Any] = []
    offset = 0
    while True:
        page = await tables.query(STAFF_TABLE, where=where, limit=500, offset=offset, scope=org_id)
        batch = list(page.documents or [])
        rows.extend(batch)
        if len(batch) < 500:
            return rows
        offset += len(batch)


def _limits_from(rows: list[Any]) -> dict[str, dict[str, Any]]:
    by_user: dict[str, dict[str, set[str]]] = {}
    for row in rows:
        data = row.data if isinstance(row.data, dict) else {}
        user_id = str(data.get("user_id") or "")
        if user_id:
            by_user.setdefault(user_id, {}).setdefault(str(data.get("kind") or ""), set()).add(str(data.get("value") or ""))
    return {
        user_id: {
            "type_keys": sorted(kinds.get("type", set())) if docs_access.TYPES_LIMITED in kinds else None,
            "organization_ids": sorted(kinds.get("org", set())) if docs_access.ORGS_LIMITED in kinds else None,
        }
        for user_id, kinds in by_user.items()
    }


async def _active_organization_ids() -> list[str]:
    return sorted(str(_field(org, "id") or "") for org in await organizations.list() or []
                  if _field(org, "id") and _field(org, "is_active") is not False)


def file_prefixes(type_keys: list[str] | None, organization_ids: list[str]) -> list[str]:
    """Managed-file prefixes (``<org>/<itglue|bifrost>/<segment>``) for a staff member's limits."""
    if type_keys is None:
        return sorted(set(organization_ids))
    segments = {grant_file_segment(key) for key in type_keys}
    if docs_access.ALL_ASSETS in type_keys:
        segments.add("configurations")
    return sorted({f"{org}/{source}/{segment}" for org in organization_ids for source in ("itglue", "bifrost") for segment in segments})


def _documents(org_id: str, user_id: str, type_keys: list[str] | None, organization_ids: list[str] | None,
               all_organizations: list[str]) -> list[dict[str, Any]]:
    values: list[tuple[str, str]] = []
    if type_keys is not None:
        values.append((docs_access.TYPES_LIMITED, user_id))
        values.extend(("type", key) for key in type_keys)
    if organization_ids is not None:
        values.append((docs_access.ORGS_LIMITED, user_id))
        values.extend(("org", org) for org in organization_ids)
    if values:
        orgs = organization_ids if organization_ids is not None else all_organizations
        values.extend(("path", prefix) for prefix in file_prefixes(type_keys, orgs))
    return [{"id": stable_id(org_id, "staff-access", f"{user_id}:{kind}:{value}"),
             "data": {"organization_id": org_id, "user_id": user_id, "kind": kind, "value": value}} for kind, value in values]


async def _write_user(org_id: str, user_id: str, type_keys: list[str] | None, organization_ids: list[str] | None,
                      all_organizations: list[str]) -> None:
    wanted = _documents(org_id, user_id, type_keys, organization_ids, all_organizations)
    wanted_ids = {doc["id"] for doc in wanted}
    stale = [str(row.id) for row in await _rows(org_id, user_id) if str(row.id) not in wanted_ids]
    # Write the new rows before removing old ones, so a failure never widens access.
    # (Single-row calls: the batch endpoint does not resolve Solution tables under an org scope.)
    for start in range(0, len(wanted), _CONCURRENCY):
        await asyncio.gather(*(tables.upsert(STAFF_TABLE, doc["id"], doc["data"], scope=org_id) for doc in wanted[start:start + _CONCURRENCY]))
    for start in range(0, len(stale), _CONCURRENCY):
        await asyncio.gather(*(tables.delete_document(STAFF_TABLE, doc_id, scope=org_id) for doc_id in stale[start:start + _CONCURRENCY]))


async def _docs_roles_by_user() -> dict[str, str]:
    """Highest Docs role per user (Administrator > Editor > Reader)."""
    rank = {READER_ROLE: 1, EDITOR_ROLE: 2, ADMIN_ROLE: 3}
    best: dict[str, str] = {}
    for role in await roles.list() or []:
        name = str(_field(role, "name") or "")
        if name not in rank:
            continue
        for member in await roles.list_users(str(_field(role, "id"))) or []:
            member_id = str(member)
            if rank[name] > rank.get(best.get(member_id, ""), 0):
                best[member_id] = name
    return best


@workflow(name="docs_staff_access_overview", description="Provider staff with their Docs role and record-type and organization limits.", category="Bifrost Docs")
async def docs_staff_access_overview() -> dict[str, Any]:
    org_id = await _require_staff_admin("Viewing staff access")
    limits = _limits_from(await _rows(org_id))
    docs_roles = await _docs_roles_by_user()
    staff = []
    for user in await users.list(org_id=org_id) or []:
        user_id = str(_field(user, "id") or "")
        if not user_id or _field(user, "is_active") is False:
            continue
        role = "Platform administrator" if _field(user, "is_superuser") else docs_roles.get(user_id)
        limit = limits.get(user_id, {"type_keys": None, "organization_ids": None})
        staff.append({"id": user_id, "name": _field(user, "name") or _field(user, "email"), "email": _field(user, "email"),
                      "role": role, "unlimited": role in {ADMIN_ROLE, "Platform administrator"}, **limit})
    staff.sort(key=lambda person: str(person["name"] or "").casefold())
    return {"staff": staff}


@workflow(name="docs_set_staff_access", description="Limit a provider staff member to some record types and/or organizations (None = unlimited).", category="Bifrost Docs")
async def docs_set_staff_access(user_id: str, type_keys: list[str] | None = None, organization_ids: list[str] | None = None) -> dict[str, Any]:
    org_id = await _require_staff_admin("Changing staff access")
    target = str(user_id or "").strip()
    staff_ids = {str(_field(user, "id") or "") for user in await users.list(org_id=org_id) or []}
    if not target or target not in staff_ids:
        raise UserError("Choose a member of the provider organization")
    keys = None if type_keys is None else sorted({str(key).strip() for key in type_keys if str(key).strip()})
    if keys is not None:
        invalid = [key for key in keys if not _valid_type_key(key)]
        if invalid:
            raise UserError(f"Unknown record types: {', '.join(invalid)}")
    all_orgs = await _active_organization_ids()
    orgs = None if organization_ids is None else sorted({str(org).strip() for org in organization_ids if str(org).strip()})
    if orgs is not None:
        unknown = sorted(set(orgs) - set(all_orgs))
        if unknown:
            raise UserError("Some selected organizations are not available")
    await _write_user(org_id, target, keys, orgs, all_orgs)
    return {"user_id": target, "type_keys": keys, "organization_ids": orgs}


@workflow(name="docs_refresh_staff_file_paths", description="Recompute limited staff members' managed-file prefixes (covers organizations added since). Runs daily.", category="Bifrost Docs")
async def docs_refresh_staff_file_paths() -> dict[str, Any]:
    await assets.require_ready()
    if not docs_access.caller_is_provider(context):
        raise UserError("Staff access is managed in the provider organization")
    # A globally installed Solution's schedules run with no organization. Every
    # limit row belongs to the provider, so the rows say which one that is.
    org_id = str(getattr(context, "org_id", "") or "").strip()
    if not org_id:
        owners = {str((row.data if isinstance(row.data, dict) else {}).get("organization_id") or "") for row in await _rows(None)}
        if not owners:
            return {"refreshed": 0}
        if len(owners) != 1 or "" in owners:
            raise UserError("Staff limits do not belong to one provider organization")
        org_id = owners.pop()
    all_orgs = await _active_organization_ids()
    limits = _limits_from(await _rows(org_id))
    for user_id, limit in limits.items():
        await _write_user(org_id, user_id, limit["type_keys"], limit["organization_ids"], all_orgs)
    return {"refreshed": len(limits)}
