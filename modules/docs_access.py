"""Server-side role checks for Docs workflows.

Solution workflows run with Full Access, so table and file policies do not
protect rows a workflow reads or writes on a caller's behalf. Agent tool calls
are authorized by the agent's ACL rather than each workflow's role list. The
execution context exposes no role claims, so role membership is resolved from
the role directory for the original caller (never a Run As identity).
"""

from __future__ import annotations

from typing import Any

from bifrost import UserError, context, roles

from modules.record_tables import tables
from modules import assets

ADMIN_ROLE = "Bifrost Docs Administrator"
EDITOR_ROLE = "Bifrost Docs Editor"
READER_ROLE = "Bifrost Docs Reader"
DOCS_ROLES = frozenset({ADMIN_ROLE, EDITOR_ROLE, READER_ROLE})


def _identity() -> tuple[str, bool]:
    """Original caller and their platform-admin fact.

    When the runtime records an original user, it is authoritative: a Run As
    identity must not lend its own roles or platform status to the caller.
    """
    return _identity_of(context)


def _identity_of(ctx: Any) -> tuple[str, bool]:
    original = getattr(ctx, "original_user_id", None)
    if original:
        return str(original), bool(getattr(ctx, "original_user_is_platform_admin", False))
    return str(getattr(ctx, "user_id", "") or ""), bool(getattr(ctx, "is_platform_admin", False))


def audit_actor(ctx: Any = None) -> tuple[str, str | None]:
    """Original caller's ID and display name for audit and revision rows.

    When the effective identity differs from the original caller, use only
    the original caller's name if available.
    """
    ctx = context if ctx is None else ctx
    user_id, _ = _identity_of(ctx)
    if user_id == str(getattr(ctx, "user_id", None) or ""):
        name = getattr(ctx, "name", None) or getattr(ctx, "email", None)
    else:
        name = getattr(ctx, "original_user_name", None)
    return user_id, str(name) if name else None


def _field(item: Any, name: str) -> Any:
    return item.get(name) if isinstance(item, dict) else getattr(item, name, None)

async def _member_roles(user_id: str, wanted: set[str]) -> set[str]:
    found: set[str] = set()
    if not user_id:
        return found
    for role in await roles.list() or []:
        name = str(_field(role, "name") or "")
        if name in wanted:
            members = await roles.list_users(str(_field(role, "id")))
            if user_id in {str(member) for member in members or []}:
                found.add(name)
    return found


async def caller_has_role(role_name: str) -> bool:
    user_id, _ = _identity()
    return role_name in await _member_roles(user_id, {role_name})


async def caller_is_docs_admin() -> bool:
    """Platform admins and Bifrost Docs Administrators may handle restricted rows."""
    user_id, platform_admin = _identity()
    if platform_admin:
        return True
    return ADMIN_ROLE in await _member_roles(user_id, {ADMIN_ROLE})


async def caller_can_edit() -> bool:
    user_id, platform_admin = _identity()
    if platform_admin:
        return True
    return bool(await _member_roles(user_id, {ADMIN_ROLE, EDITOR_ROLE}))


async def caller_has_docs_role() -> bool:
    """Any Docs role (Reader, Editor or Administrator), or a platform administrator."""
    user_id, platform_admin = _identity()
    if platform_admin:
        return True
    return bool(await _member_roles(user_id, set(DOCS_ROLES)))


async def require_docs_user(action: str = "This action") -> None:
    if not await caller_has_docs_role():
        raise UserError(f"{action} requires a Bifrost Docs role")


async def require_editor(action: str = "This action") -> None:
    if not await caller_can_edit():
        raise UserError(f"{action} requires Bifrost Docs Editor or Administrator access")


async def require_docs_admin(action: str = "This action") -> None:
    if not await caller_is_docs_admin():
        raise UserError(f"{action} requires Bifrost Docs Administrator access")


def is_unrestricted(data: dict[str, Any] | None) -> bool:
    """Only an explicit ``restricted: false`` is open, matching the table policies."""
    return isinstance(data, dict) and data.get("restricted") is False


async def require_unrestricted_or_admin(data: dict[str, Any] | None, noun: str = "This record") -> None:
    if isinstance(data, dict) and not is_unrestricted(data) and not await caller_is_docs_admin():
        raise UserError(f"{noun} is restricted to Bifrost Docs Administrators")


GRANTS_TABLE = "docs-type-grants"
CORE_TYPES = ("documents", "passwords", "locations", "domains", "ssl-certificates", "racks")
ALL_ASSETS = "flexible-assets:*"
# The built-in customer default requires an explicit grant for Passwords and Racks.
DEFAULT_CUSTOMER_TYPES = tuple(key for key in (*CORE_TYPES, ALL_ASSETS) if key not in {"passwords", "racks"})
# Non-grant rows in docs-type-grants. Claims and allowed_types select only the
# "organization" and "user" principal kinds, so these never grant anything:
# - "default" rows (in the provider organization) hold the customer default types;
# - one "mode" row per customer organization says whether it follows that default
#   ("default") or keeps its own organization-wide types ("custom").
DEFAULT_PRINCIPAL = "default"
MODE_PRINCIPAL = "mode"


# Managed files live at ``<org>/<itglue|bifrost>/<record type>/...``. Each type
# grant row carries the two prefixes its type unlocks, which the
# ``docs_type_*_file_paths`` claims hand to the file policies.
_FILE_SEGMENTS = {"ssl-certificates": "ssl_certificates"}


def grant_file_segment(type_key: str) -> str:
    """Storage path segment for a granted type; every custom-asset grant maps to ``flexible_assets``."""
    if type_key == ALL_ASSETS or type_key not in CORE_TYPES:
        return assets.file_segment(type_key)
    return _FILE_SEGMENTS.get(type_key, type_key)


def grant_file_prefixes(organization_id: str, type_key: str) -> dict[str, str]:
    segment = grant_file_segment(type_key)
    prefixes = {f"{source}_path_prefix": f"{organization_id}/{source}/{segment}" for source in ("itglue", "bifrost")}
    if type_key == ALL_ASSETS:
        # All types includes files that retain their pre-upgrade path.
        prefixes.update({f"legacy_{source}_prefix": f"{organization_id}/{source}/configurations" for source in ("itglue", "bifrost")})
    return prefixes


def caller_is_provider(ctx: Any = None) -> bool:
    """Provider-org member or (original-caller) platform administrator.

    ``ctx`` lets a workflow module pass its own imported ``context``.
    """
    _, platform_admin = _identity() if ctx is None else _identity_of(ctx)
    ctx = context if ctx is None else ctx
    organization = getattr(ctx, "organization", None)
    return platform_admin or bool(getattr(organization, "is_provider", False))


async def require_provider_admin(action: str = "This action", ctx: Any = None) -> None:
    """Docs Administrator in the provider org (or a platform administrator).

    Roles are not org-scoped: a customer-org user can hold Docs Administrator,
    so cross-organization operations need this provider check as well.
    """
    await require_docs_admin(action)
    if not caller_is_provider(ctx):
        raise UserError(f"{action} is restricted to provider or platform administrators")


STAFF_TABLE = "docs-staff-access"
TYPES_LIMITED = "types_limited"
ORGS_LIMITED = "orgs_limited"


async def staff_scope() -> tuple[set[str] | None, set[str] | None]:
    """(record types, organizations) a provider staff member is limited to; None means unlimited.

    Mirrors the ``docs_staff_*`` claims. Docs Administrators and platform
    administrators are never limited. Each dimension is limited only when its
    marker row exists, so an empty selection really means "none".
    """
    user_id, platform_admin = _identity()
    if platform_admin or not user_id or await caller_is_docs_admin():
        return None, None
    rows = []
    offset = 0
    while True:
        page = await tables.query(STAFF_TABLE, where={"user_id": user_id}, limit=500, offset=offset)
        batch = list(page.documents or [])
        rows.extend(batch)
        if len(batch) < 500:
            break
        offset += len(batch)
    kinds: dict[str, set[str]] = {}
    for row in rows:
        data = row.data if isinstance(row.data, dict) else {}
        if str(data.get("user_id") or "") != user_id:
            continue
        kinds.setdefault(str(data.get("kind") or ""), set()).add(str(data.get("value") or ""))
    types = kinds.get("type", set()) if TYPES_LIMITED in kinds else None
    orgs = kinds.get("org", set()) if ORGS_LIMITED in kinds else None
    return types, orgs


async def organization_allowed(organization_id: str) -> bool:
    """Whether a provider caller's staff limits include ``organization_id`` (customers are scoped elsewhere)."""
    if not caller_is_provider():
        return True
    _, orgs = await staff_scope()
    return orgs is None or organization_id in orgs


async def allowed_types(organization_id: str) -> set[str] | None:
    """Record types the caller may see in ``organization_id``; None means every type.

    Mirrors the ``docs_allowed_types`` claim (customers) and the
    ``docs_staff_*`` claims (provider staff) used by the table policies, for
    workflows (which run with Full Access and so bypass those policies).
    """
    if caller_is_provider():
        types, orgs = await staff_scope()
        if orgs is not None and organization_id not in orgs:
            return set()
        return types

    user_id, _ = _identity()
    rows = []
    offset = 0
    while True:
        page = await tables.query(GRANTS_TABLE, where={"organization_id": organization_id}, limit=500, offset=offset)
        batch = list(page.documents or [])
        rows.extend(batch)
        if len(batch) < 500:
            break
        offset += len(batch)
    granted: set[str] = set()
    for row in rows:
        data = row.data if isinstance(row.data, dict) else {}
        kind = data.get("principal_kind")
        principal = str(data.get("principal_id") or "")
        if kind == "organization" or (kind == "user" and principal == user_id):
            granted.add(str(data.get("type_key") or ""))
    granted.discard("")
    return granted


def type_allowed(allowed: set[str] | None, type_key: str, asset_type_id: str | None = None) -> bool:
    if allowed is None:
        return True
    if type_key == "configurations":  # Legacy workflow input only.
        type_key, asset_type_id = "flexible-assets", assets.CONFIGURATION_TYPE_ID
    if type_key == "flexible-assets":
        return ALL_ASSETS in allowed or bool(asset_type_id and asset_type_id in allowed)
    return type_key in allowed


async def require_type(organization_id: str, type_key: str, asset_type_id: str | None = None) -> None:
    if not type_allowed(await allowed_types(organization_id), type_key, asset_type_id):
        raise UserError("Your access does not include this kind of record")
