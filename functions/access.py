"""Record-type access for Docs (the IT Glue "asset type" group permissions equivalent).

Grants are rows in ``docs-type-grants``: an organization-wide grant plus
optional grants for individual users, unioned. Provider staff see
every type. Table policies enforce grants through the ``docs_allowed_types``
claim; workflows use ``modules.docs_access.allowed_types``.

A customer default applies to every organization that follows it. The built-in
default omits Passwords. An organization either follows the default
or keeps custom organization-wide types; the organization-wide rows are always
materialized, because claims cannot inherit. Organizations configured before
defaults existed count as custom until reset.
"""

from __future__ import annotations

import asyncio
from typing import Any

from bifrost import UserError, context, organizations, users, workflow

from modules.record_tables import tables
from modules import assets
from modules.docs_access import (ALL_ASSETS, CORE_TYPES, DEFAULT_CUSTOMER_TYPES, DEFAULT_PRINCIPAL, GRANTS_TABLE, MODE_PRINCIPAL, allowed_types,
                                 caller_is_provider, grant_file_prefixes, require_docs_admin)
from modules.migration_core import stable_id

PRINCIPAL_KINDS = {"organization", "user"}
MODES = {"default", "custom"}
_CONCURRENCY = 20
# Bifrost reserves this ID for the provider on every install. The SDK's
# Organization model can omit is_provider, including for a global schedule.
_PROVIDER_ORG_ID = "00000000-0000-0000-0000-000000000002"
_PREVIOUS_BUILT_IN_DEFAULT = ("documents", "domains", ALL_ASSETS, "locations", "passwords", "ssl-certificates")


def _field(item: Any, name: str) -> Any:
    return item.get(name) if isinstance(item, dict) else getattr(item, name, None)


async def _require_access_admin() -> None:
    await require_docs_admin("Managing Docs access")
    await assets.require_ready()
    if not caller_is_provider():
        raise UserError("Only provider administrators manage Docs access")


async def _grant_rows(organization_id: str) -> list[Any]:
    rows: list[Any] = []
    offset = 0
    while True:
        page = await tables.query(GRANTS_TABLE, where={"organization_id": organization_id}, limit=500, offset=offset)
        batch = list(page.documents or [])
        rows.extend(batch)
        if len(batch) < 500:
            return rows
        offset += len(batch)


def _clean_keys(type_keys: list[str] | None) -> list[str]:
    keys = sorted({str(key).strip() for key in type_keys or [] if str(key).strip()})
    invalid = [key for key in keys if not _valid_type_key(key)]
    if invalid:
        raise UserError(f"Unknown record types: {', '.join(invalid)}")
    return keys


def _valid_type_key(key: str) -> bool:
    if key in CORE_TYPES or key == ALL_ASSETS:
        return True
    parts = key.split("-")
    return len(key) == 36 and len(parts) == 5  # a custom asset type ID


@workflow(name="docs_my_access", description="Record types the caller may see in an organization.", category="Bifrost Docs")
async def docs_my_access(organization_id: str | None = None) -> dict[str, Any]:
    target = str(organization_id or getattr(context, "org_id", "") or "")
    if not caller_is_provider() and target != str(getattr(context, "org_id", "") or ""):
        raise UserError("You can view access only for your own organization")
    allowed = await allowed_types(target) if target else None
    return {"organization_id": target, "all_types": allowed is None, "types": sorted(allowed or [])}


@workflow(name="docs_access_overview", description="Organization-wide, role and user record-type grants plus the organization's users.", category="Bifrost Docs")
async def docs_access_overview(organization_id: str) -> dict[str, Any]:
    await _require_access_admin()
    target = str(organization_id or "").strip()
    if not target:
        raise UserError("organization_id is required")
    principals: dict[tuple[str, str], dict[str, Any]] = {}
    for row in await _grant_rows(target):
        data = row.data if isinstance(row.data, dict) else {}
        if data.get("principal_kind") not in PRINCIPAL_KINDS:
            continue
        key = (str(data.get("principal_kind")), str(data.get("principal_id")))
        entry = principals.setdefault(key, {"principal_kind": key[0], "principal_id": key[1], "principal_label": data.get("principal_label") or key[1], "type_keys": []})
        entry["type_keys"].append(str(data.get("type_key")))
    people = []
    for user in await users.list(org_id=target) or []:
        if _field(user, "is_active") is False:
            continue
        people.append({"id": str(_field(user, "id")), "name": _field(user, "name") or _field(user, "email"), "email": _field(user, "email")})
    people.sort(key=lambda person: str(person["name"] or "").casefold())
    mode = await _org_mode(target)
    return {"organization_id": target, "mode": mode, "default_types": await _default_types(), "grants": sorted(principals.values(), key=lambda g: (g["principal_kind"] != "organization", str(g["principal_label"]).casefold())), "users": people}


@workflow(name="docs_set_access", description="Replace the record types granted to an organization (which then stops following the customer default) or a user.", category="Bifrost Docs")
async def docs_set_access(organization_id: str, principal_kind: str, principal_id: str, type_keys: list[str], principal_label: str | None = None) -> dict[str, Any]:
    await _require_access_admin()
    result = await _replace_grants(organization_id, principal_kind, principal_id, type_keys, principal_label)
    if result["principal_kind"] == "organization":
        await _set_mode(result["organization_id"], "custom")
    return result


async def _replace_grants(organization_id: str, principal_kind: str, principal_id: str, type_keys: list[str], principal_label: str | None = None) -> dict[str, Any]:
    target = str(organization_id or "").strip()
    kind = str(principal_kind or "").strip()
    principal = target if kind == "organization" else str(principal_id or "").strip()
    if not target or kind not in PRINCIPAL_KINDS or not principal:
        raise UserError("organization_id, a principal_kind of organization or user, and principal_id are required")
    keys = _clean_keys(type_keys)
    existing = [row for row in await _grant_rows(target) if _field(row.data, "principal_kind") == kind and str(_field(row.data, "principal_id")) == principal]
    keep = {str(_field(row.data, "type_key")) for row in existing
            if all(_field(row.data, k) == v for k, v in grant_file_prefixes(target, str(_field(row.data, "type_key"))).items())}
    for row in existing:
        if str(_field(row.data, "type_key")) not in keys:
            await tables.delete_document(GRANTS_TABLE, str(row.id), scope=target)
    label = (principal_label or ("Everyone" if kind == "organization" else principal))[:200]
    for key in keys:
        if key in keep:
            continue
        await tables.upsert(GRANTS_TABLE, stable_id(target, "type-grant", f"{kind}:{principal}:{key}"), {
            "organization_id": target, "principal_kind": kind, "principal_id": principal, "principal_label": label, "type_key": key,
            **grant_file_prefixes(target, key),
        })
    return {"organization_id": target, "principal_kind": kind, "principal_id": principal, "type_keys": keys}


def _provider_org_id() -> str:
    org_id = str(getattr(context, "org_id", "") or "").strip()
    if not org_id:
        raise UserError("No provider organization is available")
    return org_id


async def _all_rows(where: dict[str, Any]) -> list[Any]:
    rows: list[Any] = []
    offset = 0
    while True:
        page = await tables.query(GRANTS_TABLE, where=where, limit=1000, offset=offset)
        batch = list(page.documents or [])
        rows.extend(batch)
        if len(batch) < 1000:
            return rows
        offset += len(batch)


async def _saved_default_types() -> list[str] | None:
    rows = await _all_rows({"principal_kind": DEFAULT_PRINCIPAL})
    if not rows:
        return None
    return sorted({str(_field(row.data, "type_key") or "") for row in rows} - {"", "none"})


async def _default_types() -> list[str]:
    """Return the administrator's saved customer default or the built-in default."""
    saved = await _saved_default_types()
    return sorted(DEFAULT_CUSTOMER_TYPES) if saved is None else saved


async def _org_mode(organization_id: str) -> str:
    rows = await _all_rows({"principal_kind": MODE_PRINCIPAL, "organization_id": organization_id})
    if rows:
        return str(_field(rows[0].data, "type_key") or "custom")
    has_grant = await _all_rows({"principal_kind": "organization", "organization_id": organization_id})
    return "custom" if has_grant else "default"


async def _set_mode(organization_id: str, mode: str) -> None:
    await tables.upsert(GRANTS_TABLE, stable_id(organization_id, "type-grant-mode", organization_id), {
        "organization_id": organization_id, "principal_kind": MODE_PRINCIPAL, "principal_id": organization_id,
        "principal_label": "Access mode", "type_key": mode})


async def _customer_organizations() -> list[tuple[str, str]]:
    found = []
    for organization in await organizations.list() or []:
        org_id = str(_field(organization, "id") or "")
        if not org_id or org_id == _PROVIDER_ORG_ID or _field(organization, "is_provider"):
            continue
        if _field(organization, "is_active") is not False:
            found.append((org_id, str(_field(organization, "name") or org_id)))
    return sorted(found, key=lambda item: item[1].casefold())


async def _modes_by_org() -> tuple[dict[str, str], dict[str, list[str]]]:
    """Explicit modes, and each organization's organization-wide types, in two queries."""
    modes = {str(_field(row.data, "organization_id")): str(_field(row.data, "type_key") or "custom") for row in await _all_rows({"principal_kind": MODE_PRINCIPAL})}
    types: dict[str, list[str]] = {}
    for row in await _all_rows({"principal_kind": "organization"}):
        types.setdefault(str(_field(row.data, "organization_id")), []).append(str(_field(row.data, "type_key") or ""))
    return modes, types


async def _apply_default(org_ids: list[str], default_types: list[str]) -> None:
    async def one(org_id: str) -> None:
        await _replace_grants(org_id, "organization", org_id, default_types, "Everyone")
        await _set_mode(org_id, "default")
    for start in range(0, len(org_ids), _CONCURRENCY):
        await asyncio.gather(*(one(org_id) for org_id in org_ids[start:start + _CONCURRENCY]))


def _following(org_ids: list[str], modes: dict[str, str], types: dict[str, list[str]]) -> list[str]:
    """Organizations that follow the default: marked so, or never configured at all."""
    return [org_id for org_id in org_ids if modes.get(org_id) == "default" or (org_id not in modes and org_id not in types)]


def _passwords_review_reason(mode: str | None, type_keys: list[str], using_built_in_default: bool) -> str | None:
    if "passwords" not in type_keys or mode == "custom":
        return None
    if mode != "default":
        return "no_confirmed_access_mode"
    # An interrupted custom save may have changed the grants without updating the mode.
    if using_built_in_default and sorted(type_keys) != sorted(_PREVIOUS_BUILT_IN_DEFAULT):
        return "grants_differ_from_previous_default"
    return None


@workflow(name="docs_customer_access_defaults", description="The customer default record types and whether each customer organization follows it.", category="Bifrost Docs")
async def docs_customer_access_defaults() -> dict[str, Any]:
    await _require_access_admin()
    saved = await _saved_default_types()
    default_types = sorted(DEFAULT_CUSTOMER_TYPES) if saved is None else saved
    modes, types = await _modes_by_org()
    orgs = []
    for org_id, name in await _customer_organizations():
        stored_mode = modes.get(org_id)
        stored_types = sorted(types.get(org_id, []))
        mode = stored_mode or ("custom" if org_id in types else "default")
        review_reason = _passwords_review_reason(stored_mode, stored_types, saved is None)
        orgs.append({"id": org_id, "name": name, "mode": mode,
                     "type_keys": stored_types if mode == "custom" or review_reason else default_types,
                     "passwords_review_reason": review_reason})
    return {"default_types": default_types, "organizations": orgs}


@workflow(name="docs_set_customer_default", description="Change the customer default record types and apply them to every organization that follows the default.", category="Bifrost Docs")
async def docs_set_customer_default(type_keys: list[str]) -> dict[str, Any]:
    await _require_access_admin()
    keys = _clean_keys(type_keys)
    provider = _provider_org_id()
    existing = await _all_rows({"principal_kind": DEFAULT_PRINCIPAL})
    wanted = keys or ["none"]  # Keep an explicitly empty default distinct from the built-in default.
    for key in wanted:
        await tables.upsert(GRANTS_TABLE, stable_id(provider, "type-grant-default", key), {
            "organization_id": provider, "principal_kind": DEFAULT_PRINCIPAL, "principal_id": provider,
            "principal_label": "Customer default", "type_key": key})
    for row in existing:
        if str(_field(row.data, "type_key")) not in wanted:
            await tables.delete_document(GRANTS_TABLE, str(row.id))
    modes, types = await _modes_by_org()
    following = _following([org_id for org_id, _ in await _customer_organizations()], modes, types)
    await _apply_default(following, keys)
    return {"default_types": keys, "applied_to": len(following)}


@workflow(name="docs_use_customer_default", description="Make one customer organization follow the customer default again.", category="Bifrost Docs")
async def docs_use_customer_default(organization_id: str) -> dict[str, Any]:
    await _require_access_admin()
    target = str(organization_id or "").strip()
    if target not in {org_id for org_id, _ in await _customer_organizations()}:
        raise UserError("Choose a customer organization")
    default_types = await _default_types()
    await _apply_default([target], default_types)
    return {"organization_id": target, "mode": "default", "type_keys": default_types}


@workflow(name="docs_reset_customer_access", description="Reset every customer organization to the customer default, optionally removing personal grants too.", category="Bifrost Docs")
async def docs_reset_customer_access(remove_personal_grants: bool = False, dry_run: bool = False) -> dict[str, Any]:
    await _require_access_admin()
    org_ids = [org_id for org_id, _ in await _customer_organizations()]
    personal = [row for row in await _all_rows({"principal_kind": "user"}) if str(_field(row.data, "organization_id")) in set(org_ids)] if remove_personal_grants else []
    if not dry_run:
        await _apply_default(org_ids, await _default_types())
        for start in range(0, len(personal), _CONCURRENCY):
            await asyncio.gather(*(tables.delete_document(GRANTS_TABLE, str(row.id)) for row in personal[start:start + _CONCURRENCY]))
    return {"organizations": len(org_ids), "personal_grants_removed": len(personal), "dry_run": dry_run}


@workflow(name="docs_seed_access_defaults", description="Apply the customer default to organizations that follow it, including ones added since. Runs daily.", category="Bifrost Docs")
async def docs_seed_access_defaults(dry_run: bool = False) -> dict[str, Any]:
    await assets.require_ready()
    if not caller_is_provider():
        raise UserError("Customer access is managed in the provider organization")
    saved = await _saved_default_types()
    default_types = sorted(DEFAULT_CUSTOMER_TYPES) if saved is None else saved
    modes, types = await _modes_by_org()
    following = _following([org_id for org_id, _ in await _customer_organizations()], modes, types)
    stale = [org_id for org_id in following
             if not _passwords_review_reason(modes.get(org_id), types.get(org_id, []), saved is None)
             and (sorted(types.get(org_id, [])) != default_types or modes.get(org_id) != "default")]
    if not dry_run:
        await _apply_default(stale, default_types)
    return {"seeded": len(stale), "following": len(following), "dry_run": dry_run, "default_types": default_types}


@workflow(name="docs_backfill_grant_file_prefixes", description="Add the per-type managed-file prefixes to existing record-type grants.", category="Bifrost Docs")
async def docs_backfill_grant_file_prefixes(dry_run: bool = False) -> dict[str, Any]:
    """Grants written before file prefixes existed unlock no customer files until backfilled."""
    await _require_access_admin()
    updated = 0
    organization_ids = {str(_field(org, "id") or "") for org in await organizations.list() or []}
    for org_id in sorted(organization_ids - {""}):
        for row in await _grant_rows(org_id):
            data = row.data if isinstance(row.data, dict) else {}
            if data.get("principal_kind") not in PRINCIPAL_KINDS:
                continue
            wanted = grant_file_prefixes(org_id, str(data.get("type_key") or ""))
            if all(data.get(key) == value for key, value in wanted.items()):
                continue
            updated += 1
            if not dry_run:
                await tables.upsert(GRANTS_TABLE, str(row.id), {**data, **wanted})
    return {"updated": updated, "dry_run": dry_run}
