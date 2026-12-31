"""Organization exports and runbooks, built by one checkpointed job machinery.

An export row has a ``format``: ``zip`` (the default; per-kind CSVs,
attachments and a manifest, Docs Administrators only) or ``runbook`` (one
standalone, print-ready HTML file any Docs role may generate for the
organizations and record kinds it can see; see ``modules/runbook_html``).

An export covers one or more organizations. ``docs_export_start`` authorizes the
caller and freezes a plan (organizations, the record kinds each may export, and
the restriction/secret settings) into a ``docs-exports`` row. A chain of
asynchronous ``docs_export_step`` executions then pages through each
organization's tables under a time budget, checkpointing CSV page parts to
managed storage, and finally assembles the zip. Each step holds a generation
lease, so a late or duplicate step can never overwrite newer progress.

Workflows run with Full Access, so every access rule the table policies apply
is applied here: provider vs. customer organization scope, the
``docs_allowed_types`` grants, and restricted rows only for Docs
Administrators. Password values are exported only when explicitly requested
by a caller with the Passwords grant in every selected organization (the same
access as revealing them); that export is audited per organization, and
starting, resuming or downloading it re-checks the grant.
"""

from __future__ import annotations

import base64
import hashlib
import csv
import io
import json
import logging
import re
import time
import uuid
import zipfile
from datetime import datetime, timedelta, timezone
from typing import Any

from bifrost import UserError, context, files, organizations, workflow, workflows

from modules.record_tables import tables
from modules import assets, docs_access
from modules.document_metadata import METADATA_FIELDS
from modules import runbook_html as rb
from modules.docs_secrets import decrypt_with, load_keyring
from modules.managed_files import complete_signed_upload, signed_upload_headers

logger = logging.getLogger(__name__)

EXPORTS_TABLE = "docs-exports"
AUDIT_TABLE = "docs-audit-events"
STEP_REF = "functions/exports.py::docs_export_step"
RUNBOOK_STEP_REF = "functions/exports.py::docs_runbook_step"
ATTACHMENTS_TABLE = "docs-attachments"
FORMAT_ZIP = "zip"
FORMAT_RUNBOOK = "runbook"
EXPORT_LOCATION = "docs-exports"
ACTIVE = frozenset({"queued", "running", "assembling"})
FORMAT_VERSION = 1
PAGE_SIZE = 500
MAX_ROWS_PER_KIND = 50_000
MAX_ORGANIZATIONS = 100
STEP_BUDGET_SECONDS = 240
# Finished files are deleted, and their links stop working, once they expire.
RETENTION_MIN_DAYS = 1
RETENTION_MAX_DAYS = 14
RETENTION_DEFAULT_DAYS = 7
# A job still marked active this long after its last update is abandoned and may be purged.
STALE_ACTIVE = timedelta(days=1)
MAX_FILE_BYTES = 10 * 1024 * 1024
MAX_FILES_BYTES = 50 * 1024 * 1024
_FORMULA_PREFIXES = ("=", "+", "-", "@", "\t", "\r")
# Runbooks embed images as data URIs; past these caps an image becomes a placeholder.
RUNBOOK_MAX_IMAGE_BYTES = 10 * 1024 * 1024
RUNBOOK_MAX_IMAGES_BYTES = 150 * 1024 * 1024
RUNBOOK_PAGE_SIZES = {"documents": 25}
RUNBOOK_META_MAX_ROWS = 20_000
RUNBOOK_KIND_ORDER = ("documents", "locations", "passwords", "domains", "ssl_certificates", "flexible_assets")
META_TASK = "_meta"
_IMAGE_TYPES = {"png": "image/png", "jpg": "image/jpeg", "jpeg": "image/jpeg", "gif": "image/gif", "webp": "image/webp",
                "bmp": "image/bmp", "svg": "image/svg+xml"}

# Columns per kind are fixed so every CSV has a stable header and nothing new
# (imported payloads, ciphertext) can leak in through a schema change.
_SOURCE = ["source_system", "source_id", "source_url", "source_updated_at"]
KINDS: dict[str, dict[str, Any]] = {
    "documents": {"table": "docs-documents", "type_key": "documents", "restricted": True,
                  "columns": ["id", "organization_id", "name", "folder_id", "status", "visibility", "archived", "restricted", "published_at", *METADATA_FIELDS, *_SOURCE, "content"]},
    "document_folders": {"table": "docs-document-folders", "type_key": "documents", "restricted": True,
                         "columns": ["id", "organization_id", "name", "parent_id", "icon", "restricted", "source_system", "source_id"]},
    "configurations": {"table": assets.ASSETS_TABLE, "type_key": "configurations", "restricted": True,
                       "columns": ["id", "organization_id", "name", "hostname", "configuration_type_name", "configuration_status_name", "manufacturer_name", "model_name", "serial_number", "asset_tag", "ip_address", "primary_ip", "mac_address", "installed_at", "purchased_at", "warranty_expires_at", "is_enabled", "archived", "interfaces", "notes", "source_system", "source_id", "source_updated_at"]},
    "locations": {"table": "docs-locations", "type_key": "locations", "restricted": False,
                  "columns": ["id", "organization_id", "name", "address_1", "address_2", "city", "region", "postal_code", "country", "phone", "notes", "is_enabled", "archived", "source_system", "source_id", "source_updated_at"]},
    "passwords": {"table": "docs-passwords", "type_key": "passwords", "restricted": True,
                  "columns": ["id", "organization_id", "name", "username", "url", "category_name", "folder_id", "resource_type", "resource_id", "has_password", "has_totp", "has_notes", "restricted", "archived", *_SOURCE]},
    "password_folders": {"table": "docs-password-folders", "type_key": "passwords", "restricted": True,
                         "columns": ["id", "organization_id", "name", "parent_id", "restricted", "source_system", "source_id"]},
    "domains": {"table": "docs-domains", "type_key": "domains", "restricted": True, "optional": True,
                "columns": ["id", "organization_id", "name", "registrar_name", "expires_on", "notes", "restricted", "archived", *_SOURCE]},
    "ssl_certificates": {"table": "docs-ssl-certificates", "type_key": "ssl-certificates", "restricted": True, "optional": True,
                         "columns": ["id", "organization_id", "name", "host", "issued_by", "issuer_organization", "signature_algorithm", "valid_until", "certificate", "notes", "restricted", "archived", *_SOURCE]},
    "flexible_asset_types": {"table": "docs-flexible-asset-types", "type_key": "flexible-assets", "restricted": False,
                             "columns": ["id", "organization_id", "name", "icon", "active", "fields", "source_system", "source_id"]},
    "flexible_assets": {"table": assets.ASSETS_TABLE, "type_key": "flexible-assets", "restricted": True,
                        "columns": ["id", "organization_id", "flexible_asset_type_id", "name", "traits", "is_enabled", "archived", "restricted", "source_system", "source_id", "source_updated_at"]},
    "racks": {"table": "docs-racks", "type_key": "racks", "restricted": False, "optional": True,
              "columns": ["id", "organization_id", "name", "location_id", "room", "status", "height_u", "top_down", "serial_number", "asset_tag", "power_capacity_w", "notes"]},
    "rack_devices": {"table": "docs-rack-devices", "type_key": "racks", "restricted": False, "optional": True,
                     "columns": ["id", "organization_id", "rack_id", "position_u", "u_height", "face", "full_depth", "name", "role", "status", "manufacturer", "model", "serial_number", "asset_tag", "asset_id", "power_draw_w", "ports", "notes"]},
    "rack_cables": {"table": "docs-rack-cables", "type_key": "racks", "restricted": False, "optional": True,
                    "columns": ["id", "organization_id", "a_device_id", "a_port", "b_device_id", "b_port", "kind", "status", "label", "color", "length_cm", "notes"]},
    "attachments": {"table": "docs-attachments", "type_key": None, "restricted": True,
                    "columns": ["id", "organization_id", "parent_type", "parent_id", "file_kind", "file_name", "content_type", "size_bytes", "sha256", "restricted", "quarantined", "storage_location", "storage_path", "export_path", "included_in_export"]},
}
# Configurations remain an explicit legacy export alias, but normal exports
# show the unified flexible-asset collection once.
KIND_ORDER = tuple(kind for kind in KINDS if kind != "configurations")
PASSWORD_SECRET_COLUMNS = ["password", "password_notes", "otp_secret"]
_ATTACHMENT_PARENT_KINDS = {"documents": "documents", "configurations": "configurations", "locations": "locations", "flexible_assets": "flexible_assets"}
PUBLIC_FIELDS = ("organization_ids", "organization_names", "kinds", "include_passwords", "status", "phase", "counts",
                 "files_included", "files_skipped", "file_name", "size_bytes", "requested_by", "requested_by_name",
                 "created_at", "updated_at", "completed_at", "error", "images_included", "images_omitted", "retention_days")


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _data(row: Any) -> dict[str, Any]:
    value = getattr(row, "data", None)
    return value if isinstance(value, dict) else {}


def _caller_org_id() -> str:
    return str(getattr(context, "org_id", "") or "").strip()


async def _require_password_access(organization_ids: list[str]) -> None:
    """Password values follow the same access as revealing them: the Passwords grant in every organization."""
    for org_id in organization_ids:
        if not docs_access.type_allowed(await docs_access.allowed_types(org_id), "passwords"):
            raise UserError("Your access does not include passwords for every selected organization")


def _organization_field(organization: Any, field: str, default: Any = None) -> Any:
    if isinstance(organization, dict):
        return organization.get(field, default)
    return getattr(organization, field, default)


def _slug(value: str) -> str:
    return re.sub(r"[^A-Za-z0-9]+", "-", value).strip("-")[:60] or "organization"


def safe_file_name(value: Any) -> str:
    cleaned = re.sub(r"[^A-Za-z0-9._-]+", "_", str(value or "").strip()).strip("._")
    return (cleaned or "file")[:180]


def csv_cell(value: Any) -> str:
    """Serialize one value; text that a spreadsheet would run as a formula is quoted."""
    if value is None:
        return ""
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, (int, float)):
        return str(value)
    if isinstance(value, (dict, list)):
        return json.dumps(value, ensure_ascii=False, sort_keys=True)
    text = str(value)
    return f"'{text}" if text.startswith(_FORMULA_PREFIXES) else text


def csv_text(columns: list[str], records: list[dict[str, Any]], *, header: bool) -> str:
    buffer = io.StringIO()
    writer = csv.writer(buffer, lineterminator="\r\n")
    if header:
        writer.writerow(columns)
    for record in records:
        writer.writerow([csv_cell(record.get(column)) for column in columns])
    return buffer.getvalue()


def kind_columns(kind: str, include_passwords: bool) -> list[str]:
    columns = list(KINDS[kind]["columns"])
    if kind == "passwords" and include_passwords:
        columns += PASSWORD_SECRET_COLUMNS
    return columns


def export_format(data: dict[str, Any]) -> str:
    return FORMAT_RUNBOOK if data.get("format") == FORMAT_RUNBOOK else FORMAT_ZIP


def normalize_retention_days(value: Any) -> int:
    if value is None or value == "":
        return RETENTION_DEFAULT_DAYS
    try:
        days = int(value)
    except (TypeError, ValueError):
        raise UserError(f"Keep files for {RETENTION_MIN_DAYS} to {RETENTION_MAX_DAYS} days") from None
    if not RETENTION_MIN_DAYS <= days <= RETENTION_MAX_DAYS or str(value).strip() not in {str(days), f"{days}.0"}:
        raise UserError(f"Keep files for {RETENTION_MIN_DAYS} to {RETENTION_MAX_DAYS} days")
    return days


def _parse_time(value: Any) -> datetime | None:
    try:
        parsed = datetime.fromisoformat(str(value))
    except (TypeError, ValueError):
        return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)


def _expiry(days: int, start: datetime | None = None) -> str:
    return ((start or datetime.now(timezone.utc)) + timedelta(days=days)).isoformat()


def expires_at(data: dict[str, Any]) -> datetime | None:
    """When the job and its file go away. Rows made before retention existed get the default."""
    stamped = _parse_time(data.get("expires_at"))
    if stamped:
        return stamped
    start = _parse_time(data.get("completed_at")) or _parse_time(data.get("created_at"))
    return start + timedelta(days=RETENTION_DEFAULT_DAYS) if start else None


def is_expired(data: dict[str, Any], now: datetime | None = None) -> bool:
    when = expires_at(data)
    return bool(when) and when <= (now or datetime.now(timezone.utc))


def is_purgeable(data: dict[str, Any], now: datetime | None = None) -> bool:
    """Expired, and not a job still being worked on (an abandoned one counts as purgeable)."""
    now = now or datetime.now(timezone.utc)
    if not is_expired(data, now):
        return False
    if data.get("status") in ACTIVE:
        touched = _parse_time(data.get("updated_at")) or _parse_time(data.get("created_at"))
        return touched is None or now - touched >= STALE_ACTIVE
    return True


def public_export(row_id: str, data: dict[str, Any]) -> dict[str, Any]:
    result = {"id": row_id, **{field: data.get(field) for field in PUBLIC_FIELDS}, "format": export_format(data)}
    when = expires_at(data)
    result["expires_at"] = when.isoformat() if when else None
    result["retention_days"] = data.get("retention_days") or RETENTION_DEFAULT_DAYS
    result["downloadable"] = data.get("status") == "completed" and bool(data.get("file_path")) and not is_expired(data)
    return result


async def _audit(organization_id: str, event_type: str, export_id: str, summary: str, metadata: dict[str, Any] | None = None,
                 entity_type: str = "export") -> None:
    actor, actor_name = docs_access.audit_actor(context)
    await tables.insert(AUDIT_TABLE, {
        "organization_id": organization_id,
        "event_type": event_type,
        "entity_type": entity_type,
        "entity_id": export_id,
        "summary": summary,
        "actor": actor or "workflow",
        "actor_name": actor_name,
        "occurred_at": _now(),
        "metadata": metadata or {},
    })


def normalize_organization_ids(values: Any) -> list[str]:
    if isinstance(values, str):
        values = [values]
    if not isinstance(values, (list, tuple)):
        raise UserError("organization_ids must be a list of organization IDs")
    result: list[str] = []
    for value in values:
        text = str(value or "").strip()
        if text and text not in result:
            result.append(text)
    if not result:
        raise UserError("Choose at least one organization to export")
    if len(result) > MAX_ORGANIZATIONS:
        raise UserError(f"An export can include at most {MAX_ORGANIZATIONS} organizations")
    return result


def normalize_kinds(values: Any, order: tuple[str, ...] = KIND_ORDER) -> list[str]:
    if values is None:
        return list(order)
    if isinstance(values, str):
        values = [values]
    wanted = {str(value).strip() for value in values or [] if str(value).strip()}
    if "flexible_assets" in wanted:
        wanted.discard("configurations")
    unknown = wanted - set(order) - {"configurations"}
    if unknown:
        raise UserError(f"Unknown export kinds: {', '.join(sorted(unknown))}")
    if not wanted:
        raise UserError("Choose at least one kind of record to export")
    return [kind for kind in (*order, "configurations") if kind in wanted]


async def _authorized_organizations(organization_ids: list[str]) -> dict[str, str]:
    """Return {id: name} for the organizations this caller may export, or raise."""
    if not docs_access.caller_is_provider():
        own = _caller_org_id()
        if not own or any(org_id != own for org_id in organization_ids):
            raise UserError("You can export only your own organization")
        organization = getattr(context, "organization", None)
        return {own: str(_organization_field(organization, "name", "") or own)}
    directory = {
        str(_organization_field(organization, "id", "") or ""): str(_organization_field(organization, "name", "") or _organization_field(organization, "id", ""))
        for organization in await organizations.list() or []
        if bool(_organization_field(organization, "is_active", True))
    }
    missing = [org_id for org_id in organization_ids if org_id not in directory]
    if missing:
        raise UserError("One or more organizations are not available for export")
    _, staff_orgs = await docs_access.staff_scope()
    if staff_orgs is not None and any(org_id not in staff_orgs for org_id in organization_ids):
        raise UserError("Your access does not include every selected organization")
    return {org_id: directory[org_id] for org_id in organization_ids}


def _kind_allowed(kind: str, allowed: set[str] | None) -> bool:
    if kind == "attachments":
        return True  # filtered per parent kind while paging
    type_key = KINDS[kind]["type_key"]
    if type_key == "flexible-assets":
        if allowed is None:
            return True
        return docs_access.ALL_ASSETS in allowed or any(key not in docs_access.CORE_TYPES for key in allowed)
    return docs_access.type_allowed(allowed, type_key)


async def build_plan(organization_ids: list[str], kinds: list[str], names: dict[str, str]) -> list[dict[str, Any]]:
    plan: list[dict[str, Any]] = []
    used_dirs: set[str] = set()
    for org_id in organization_ids:
        allowed = await docs_access.allowed_types(org_id)
        org_kinds = [kind for kind in kinds if _kind_allowed(kind, allowed)]
        asset_type_ids = None if allowed is None or docs_access.ALL_ASSETS in allowed else sorted(key for key in allowed if key not in docs_access.CORE_TYPES)
        directory = _slug(names[org_id])
        if directory in used_dirs:
            directory = f"{directory}-{_slug(org_id)[:8]}"
        used_dirs.add(directory)
        plan.append({"id": org_id, "name": names[org_id], "dir": directory, "kinds": org_kinds, "asset_type_ids": asset_type_ids,
                     "allowed_types": None if allowed is None else sorted(allowed)})
    return plan


def _tasks(plan: list[dict[str, Any]], fmt: str = FORMAT_ZIP) -> list[tuple[int, str]]:
    if fmt == FORMAT_RUNBOOK:
        # Each organization first records its folder paths and asset type definitions.
        return [(index, kind) for index, org in enumerate(plan) for kind in (META_TASK, *org["kinds"])]
    return [(index, kind) for index, org in enumerate(plan) for kind in org["kinds"]]


def _restriction_filter(kind: str, include_restricted: bool) -> dict[str, Any]:
    return {} if include_restricted or not KINDS[kind]["restricted"] else {"restricted": False}


def _row_visible(kind: str, data: dict[str, Any], org: dict[str, Any], include_restricted: bool) -> bool:
    if data.get("organization_id") != org["id"] or not assets.matches_kind(kind, data):
        return False
    if KINDS[kind]["restricted"] and not include_restricted and not docs_access.is_unrestricted(data):
        return False
    asset_type_ids = org.get("asset_type_ids")
    if kind == "flexible_assets" and asset_type_ids is not None:
        return str(data.get("flexible_asset_type_id") or "") in asset_type_ids
    if kind == "attachments":
        parent_kind = _ATTACHMENT_PARENT_KINDS.get(str(data.get("parent_type") or ""))
        if parent_kind is None:
            return False
        if parent_kind == "flexible_assets":
            return asset_type_ids is None or data.get("flexible_asset_type_id") in asset_type_ids
        allowed = org.get("allowed_types")
        return docs_access.type_allowed(None if allowed is None else set(allowed), KINDS[parent_kind]["type_key"])
    return True


def _record(kind: str, row_id: str, data: dict[str, Any]) -> dict[str, Any]:
    values = data
    if kind == "configurations":
        values = {**(data.get("traits") if isinstance(data.get("traits"), dict) else {}), **data}
    return {"id": row_id, **{key: value for key, value in values.items() if key in KINDS[kind]["columns"] and key != "id"}}


def _attachment_record(row_id: str, data: dict[str, Any], org: dict[str, Any], state: dict[str, Any]) -> dict[str, Any]:
    record = _record("attachments", row_id, data)
    size = data.get("size_bytes")
    export_path = f"{org['dir']}/files/{safe_file_name(row_id)}/{safe_file_name(data.get('file_name'))}"
    include = (
        not data.get("quarantined") and isinstance(size, int) and 0 <= size <= MAX_FILE_BYTES
        and bool(data.get("storage_path")) and bool(data.get("storage_location"))
        and int(state.get("files_bytes") or 0) + size <= MAX_FILES_BYTES
    )
    if include:
        state["files_bytes"] = int(state.get("files_bytes") or 0) + size
        state["files_included"] = int(state.get("files_included") or 0) + 1
    else:
        state["files_skipped"] = int(state.get("files_skipped") or 0) + 1
    record.update(export_path=export_path if include else "", included_in_export=include)
    return record


async def export_page(export: dict[str, Any], state: dict[str, Any], org: dict[str, Any], kind: str) -> bool:
    """Write the next page of one organization's kind; return True when the kind is complete."""
    spec = KINDS[kind]
    include_restricted = bool(export.get("include_restricted"))
    include_passwords = bool(export.get("include_passwords"))
    # Asset types are shared rows with no organization; each organization's export carries the ones it may see.
    where: dict[str, Any] = {} if kind == "flexible_asset_types" else {
        "organization_id": org["id"], **assets.asset_where(kind), **_restriction_filter(kind, include_restricted),
    }
    try:
        page = await tables.query(spec["table"], where=where or None, after_document_id=state.get("cursor") or "", limit=PAGE_SIZE, skip_count=True)
    except Exception:
        if spec.get("optional") and not state.get("cursor"):
            state.setdefault("unavailable", {}).setdefault(org["id"], []).append(kind)
            return True
        raise
    rows = list(page.documents or [])
    records: list[dict[str, Any]] = []
    keyring = await load_keyring() if kind == "passwords" and include_passwords and rows else None
    allowed_type_ids = set(org.get("asset_type_ids") or [])
    for row in rows:
        row_id = str(row.id)
        data = _data(row)
        if kind == "flexible_asset_types":
            if org.get("asset_type_ids") is not None and row_id not in allowed_type_ids:
                continue
        elif not _row_visible(kind, data, org, include_restricted):
            continue
        if kind == "attachments":
            records.append(_attachment_record(row_id, data, org, state))
            continue
        record = _record(kind, row_id, data)
        if keyring is not None:
            secret = decrypt_with(keyring, org["id"], spec["table"], row_id, data)
            record.update(password=secret.get("password", ""), password_notes=secret.get("notes", ""), otp_secret=secret.get("otp_secret", ""))
        records.append(record)
    counts = state.setdefault("counts", {}).setdefault(org["id"], {})
    counts[kind] = int(counts.get(kind) or 0) + len(records)
    if counts[kind] > MAX_ROWS_PER_KIND:
        raise UserError(f"{org['name']} has more than {MAX_ROWS_PER_KIND:,} {kind.replace('_', ' ')}; export fewer kinds or contact support")
    if records:
        path = f"{export['prefix']}/parts/{state['task_index']:04d}-{state.get('page', 0):05d}.csv"
        await files.write(path, csv_text(kind_columns(kind, include_passwords), records, header=False), location=EXPORT_LOCATION, scope=export["scope"])
        state.setdefault("parts", []).append({"task": state["task_index"], "path": path})
    state["page"] = int(state.get("page") or 0) + 1
    if len(rows) < PAGE_SIZE:
        return True
    state["cursor"] = str(rows[-1].id)
    return False


async def assemble(export_id: str, export: dict[str, Any], state: dict[str, Any]) -> tuple[bytes, dict[str, Any]]:
    plan = export["plan"]
    include_passwords = bool(export.get("include_passwords"))
    tasks = _tasks(plan)
    buffer = io.BytesIO()
    failed_files: list[str] = []
    included_bytes = 0
    with zipfile.ZipFile(buffer, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        for task_index, (org_index, kind) in enumerate(tasks):
            org = plan[org_index]
            if kind in (state.get("unavailable") or {}).get(org["id"], []):
                continue
            columns = kind_columns(kind, include_passwords)
            body = [await files.read(part["path"], location=EXPORT_LOCATION, scope=export["scope"]) for part in state.get("parts", []) if part["task"] == task_index]
            archive.writestr(f"{org['dir']}/{kind}.csv", csv_text(columns, [], header=True) + "".join(body))
            if kind != "attachments":
                continue
            for record in csv.DictReader(io.StringIO(csv_text(columns, [], header=True) + "".join(body))):
                if record.get("included_in_export") != "true":
                    continue
                try:
                    content = await files.read_bytes(record["storage_path"], location=record["storage_location"], scope=org["id"])
                except Exception:
                    failed_files.append(record["id"])
                    continue
                archive.writestr(record["export_path"], content)
                included_bytes += len(content)
        manifest = {
            "format": "bifrost-docs-export",
            "format_version": FORMAT_VERSION,
            "export_id": export_id,
            "created_at": export.get("created_at"),
            "completed_at": _now(),
            "requested_by": export.get("requested_by"),
            "secrets_included": include_passwords,
            "restricted_records_included": bool(export.get("include_restricted")),
            "kinds": export.get("kinds"),
            "organizations": [
                {"id": org["id"], "name": org["name"], "directory": org["dir"], "kinds": org["kinds"],
                 "counts": (state.get("counts") or {}).get(org["id"], {}),
                 "unavailable_kinds": (state.get("unavailable") or {}).get(org["id"], [])}
                for org in plan
            ],
            "files": {
                "included": int(state.get("files_included") or 0) - len(failed_files),
                "included_bytes": included_bytes,
                "listed_only": int(state.get("files_skipped") or 0),
                "failed_attachment_ids": failed_files,
                "per_file_limit_bytes": MAX_FILE_BYTES,
                "total_limit_bytes": MAX_FILES_BYTES,
            },
            "notes": [
                "Each organization directory holds one CSV per record kind; documents.csv carries document HTML in its content column.",
                "attachments.csv lists every attachment; files over the size limits are listed with included_in_export=false.",
                "Password values are excluded." if not include_passwords else "passwords.csv contains decrypted password values. Store this file securely.",
            ],
        }
        archive.writestr("manifest.json", json.dumps(manifest, indent=2, ensure_ascii=False))
    return buffer.getvalue(), manifest


# ---------------------------------------------------------------- runbooks


def _folder_paths(rows: dict[str, dict[str, Any]]) -> dict[str, str]:
    def path(folder_id: str, depth: int = 0) -> str:
        folder = rows.get(folder_id)
        if folder is None or depth > 32:
            return ""
        name = rb.text(folder.get("name")) or "Untitled folder"
        parent = rb.text(folder.get("parent_id"))
        return " / ".join(part for part in (path(parent, depth + 1) if parent and parent != folder_id else "", name) if part)
    return {folder_id: path(folder_id) for folder_id in rows}


def _descendants(rows: dict[str, dict[str, Any]], roots: list[str]) -> list[str]:
    children: dict[str, list[str]] = {}
    for folder_id, data in rows.items():
        children.setdefault(rb.text(data.get("parent_id")), []).append(folder_id)
    found: list[str] = []
    pending = [root for root in roots if root]
    while pending:
        current = pending.pop()
        if current in found:
            continue
        found.append(current)
        pending.extend(children.get(current, []))
    return sorted(found) + ([""] if "" in roots else [])


async def _all_rows(table: str, where: dict[str, Any]) -> list[Any]:
    rows: list[Any] = []
    cursor = ""
    while True:
        page = await tables.query(table, where=where, after_document_id=cursor, limit=PAGE_SIZE, skip_count=True)
        batch = list(page.documents or [])
        rows.extend(batch)
        if len(batch) < PAGE_SIZE:
            return rows
        if len(rows) >= RUNBOOK_META_MAX_ROWS:
            raise UserError(f"{table} has more than {RUNBOOK_META_MAX_ROWS:,} rows for one organization")
        cursor = str(batch[-1].id)


async def runbook_meta(export: dict[str, Any], state: dict[str, Any], org: dict[str, Any]) -> None:
    """Freeze one organization's visible folder paths and asset type definitions into a part."""
    include_restricted = bool(export.get("include_restricted"))
    meta: dict[str, Any] = {"folders": {}, "password_folders": {}, "asset_types": {}, "document_folder_ids": None}
    folder_sources = (("documents", "docs-document-folders", "folders", "document_folders"),
                      ("passwords", "docs-password-folders", "password_folders", "password_folders"))
    for owner, table, key, kind in folder_sources:
        if owner in org["kinds"]:
            try:
                rows = await _all_rows(table, {"organization_id": org["id"], **_restriction_filter(kind, include_restricted)})
            except Exception:
                rows = []
            visible = {str(row.id): _data(row) for row in rows if _row_visible(kind, _data(row), org, include_restricted)}
            meta[key] = _folder_paths(visible)
            if key == "folders" and org.get("folder_ids") is not None:
                meta["document_folder_ids"] = _descendants(visible, list(org["folder_ids"]))
    if {"configurations", "flexible_assets"}.intersection(org["kinds"]):
        rows = await _all_rows("docs-flexible-asset-types", {})
        granted = org.get("asset_type_ids")
        chosen = org.get("asset_type_filter")
        for row in rows:
            row_id, data = str(row.id), _data(row)
            if (granted is not None and row_id not in granted) or (chosen is not None and row_id not in chosen):
                continue
            meta["asset_types"][row_id] = {"name": rb.text(data.get("name")) or "Untitled type", "fields": data.get("fields") if isinstance(data.get("fields"), list) else []}
    path = f"{export['prefix']}/parts/{state['task_index']:04d}-meta.json"
    await files.write(path, json.dumps(meta, ensure_ascii=False), location=EXPORT_LOCATION, scope=export["scope"])
    state["parts"] = [part for part in state.get("parts", []) if part["path"] != path] + [{"task": state["task_index"], "path": path, "meta": True}]
    state.setdefault("meta", {})[org["id"]] = path


async def _read_meta(export: dict[str, Any], state: dict[str, Any], org: dict[str, Any]) -> dict[str, Any]:
    path = (state.get("meta") or {}).get(org["id"])
    if not path:
        return {"folders": {}, "password_folders": {}, "asset_types": {}, "document_folder_ids": None}
    return json.loads(await files.read(path, location=EXPORT_LOCATION, scope=export["scope"]))


def _image_type(data: dict[str, Any]) -> str | None:
    declared = str(data.get("content_type") or "").split(";")[0].strip().lower()
    if declared in _IMAGE_TYPES.values():
        return declared
    extension = str(data.get("file_name") or data.get("storage_path") or "").rsplit(".", 1)[-1].lower()
    return _IMAGE_TYPES.get(extension)


async def _resolve_images(ids: list[str], org: dict[str, Any], export: dict[str, Any], state: dict[str, Any],
                          cache: dict[str, dict[str, str]]) -> dict[str, dict[str, str]]:
    """Embed each referenced attachment the runbook may show as a data URI, within the size caps."""
    include_restricted = bool(export.get("include_restricted"))
    for attachment_id in ids:
        if attachment_id in cache:
            continue
        try:
            row = await tables.get(ATTACHMENTS_TABLE, attachment_id)
        except Exception:
            row = None
        data = _data(row) if row is not None else {}
        name = rb.text(data.get("file_name")) or "image"
        content_type = _image_type(data)
        visible = (
            row is not None and data.get("organization_id") == org["id"] and not data.get("quarantined")
            and (include_restricted or docs_access.is_unrestricted(data))
            and (not data.get("parent_type") or _row_visible("attachments", data, org, include_restricted))
            and bool(data.get("storage_path")) and bool(data.get("storage_location")) and content_type is not None
        )
        if not visible:
            cache[attachment_id] = {"omitted": name, "reason": "unavailable"}
            state["images_omitted"] = int(state.get("images_omitted") or 0) + 1
            continue
        used = int(state.get("images_bytes") or 0)
        size = data.get("size_bytes")
        if isinstance(size, int) and (size > RUNBOOK_MAX_IMAGE_BYTES or used + size > RUNBOOK_MAX_IMAGES_BYTES):
            cache[attachment_id] = {"omitted": name, "reason": "limit"}
            state["images_omitted"] = int(state.get("images_omitted") or 0) + 1
            continue
        try:
            content = await files.read_bytes(str(data["storage_path"]), location=str(data["storage_location"]), scope=org["id"])
        except Exception:
            cache[attachment_id] = {"omitted": name, "reason": "unavailable"}
            state["images_omitted"] = int(state.get("images_omitted") or 0) + 1
            continue
        if len(content) > RUNBOOK_MAX_IMAGE_BYTES or used + len(content) > RUNBOOK_MAX_IMAGES_BYTES:
            cache[attachment_id] = {"omitted": name, "reason": "limit"}
            state["images_omitted"] = int(state.get("images_omitted") or 0) + 1
            continue
        state["images_bytes"] = used + len(content)
        state["images_included"] = int(state.get("images_included") or 0) + 1
        cache[attachment_id] = {"src": f"data:{content_type};base64,{base64.b64encode(content).decode('ascii')}"}
    return cache


def _runbook_where(kind: str, org: dict[str, Any], include_restricted: bool) -> dict[str, Any]:
    return {"organization_id": org["id"], **assets.asset_where(kind), **_restriction_filter(kind, include_restricted)}


def _runbook_row_included(kind: str, data: dict[str, Any], org: dict[str, Any], include_restricted: bool, meta: dict[str, Any]) -> bool:
    if not _row_visible(kind, data, org, include_restricted) or data.get("archived") is True:
        return False
    if kind in {"configurations", "locations", "flexible_assets"} and data.get("is_enabled") is False:
        return False
    if kind == "documents" and meta.get("document_folder_ids") is not None:
        return rb.text(data.get("folder_id")) in meta["document_folder_ids"]
    if kind == "flexible_assets":
        return str(data.get("flexible_asset_type_id") or "") in meta.get("asset_types", {})
    return True


_HTML_FIELDS = ("content", "notes")


async def runbook_page(export: dict[str, Any], state: dict[str, Any], org: dict[str, Any], kind: str) -> bool:
    """Render the next page of one organization's kind into a JSON part; True when the kind is complete."""
    if kind == META_TASK:
        await runbook_meta(export, state, org)
        return True
    spec = KINDS[kind]
    include_restricted = bool(export.get("include_restricted"))
    page_size = RUNBOOK_PAGE_SIZES.get(kind, PAGE_SIZE)
    try:
        page = await tables.query(spec["table"], where=_runbook_where(kind, org, include_restricted), after_document_id=state.get("cursor") or "",
                                  limit=page_size, skip_count=True)
    except Exception:
        if spec.get("optional") and not state.get("cursor"):
            state.setdefault("unavailable", {}).setdefault(org["id"], []).append(kind)
            return True
        raise
    rows = list(page.documents or [])
    meta = await _read_meta(export, state, org)
    images: dict[str, dict[str, str]] = {}
    entries: list[dict[str, Any]] = []
    for row in rows:
        row_id, data = str(row.id), _data(row)
        if not _runbook_row_included(kind, data, org, include_restricted, meta):
            continue
        referenced: list[str] = []
        for key in _HTML_FIELDS:
            referenced += rb.attachment_ids(data.get(key))
        if kind in {"configurations", "flexible_assets"} and isinstance(data.get("traits"), dict):
            for value in data["traits"].values():
                referenced += rb.attachment_ids(value)
        if referenced:
            await _resolve_images(list(dict.fromkeys(referenced)), org, export, state, images)
        entries.append(_runbook_entry(kind, row, row_id, data, org, meta, images))
    counts = state.setdefault("counts", {}).setdefault(org["id"], {})
    counts[kind] = int(counts.get(kind) or 0) + len(entries)
    if counts[kind] > MAX_ROWS_PER_KIND:
        raise UserError(f"{org['name']} has more than {MAX_ROWS_PER_KIND:,} {kind.replace('_', ' ')}; choose fewer kinds")
    if entries:
        path = f"{export['prefix']}/parts/{state['task_index']:04d}-{state.get('page', 0):05d}.json"
        await files.write(path, json.dumps(entries, ensure_ascii=False), location=EXPORT_LOCATION, scope=export["scope"])
        state["parts"] = [part for part in state.get("parts", []) if part["path"] != path] + [{"task": state["task_index"], "path": path}]
    state["page"] = int(state.get("page") or 0) + 1
    if len(rows) < page_size:
        return True
    state["cursor"] = str(rows[-1].id)
    return False


def _runbook_entry(kind: str, row: Any, row_id: str, data: dict[str, Any], org: dict[str, Any], meta: dict[str, Any],
                   images: dict[str, dict[str, str]]) -> dict[str, Any]:
    if kind == "documents":
        folder = meta.get("folders", {}).get(rb.text(data.get("folder_id")), "")
        name = rb.text(data.get("name")) or "Untitled document"
        anchor = rb.anchor(org["id"], "doc", row_id)
        return {"sort": [0 if folder else 1, folder.casefold(), name.casefold(), row_id], "folder": folder, "name": name,
                **{key: data.get(key) for key in METADATA_FIELDS},
                "anchor": anchor, "updated": data.get("source_updated_at") or data.get("updated_at") or getattr(row, "updated_at", None),
                "body": rb.rich_or_text(data.get("content"), images, id_prefix=f"{anchor}-")}
    if kind in {"configurations", "flexible_assets"}:
        asset_type = meta.get("asset_types", {}).get(str(data.get("flexible_asset_type_id") or ""), {})
        return rb.build_record_entry(kind, row_id, data, org, group=asset_type.get("name", "Assets"),
                                     fields_builder=lambda: rb.asset_record_fields(data.get("traits"), asset_type.get("fields"), data.get("secret_fields"), images))
    builders = {
        "locations": lambda: rb.location_fields(data, images),
        "passwords": lambda: rb.password_fields(data, meta.get("password_folders", {}).get(rb.text(data.get("folder_id")), "")),
        "domains": lambda: rb.domain_fields(data, images),
        "ssl_certificates": lambda: rb.certificate_fields(data, images),
    }
    return rb.build_record_entry(kind, row_id, data, org, fields_builder=builders[kind])


def runbook_file_name(names: list[str], when: datetime) -> str:
    label = re.sub(r'[\\/:*?"<>|\x00-\x1f]+', " ", names[0]).strip()[:80] if len(names) == 1 else f"{len(names)} organizations"
    return f"Runbook - {label or 'Organization'} - {when.strftime('%Y-%m-%d')}.html"


async def assemble_runbook(export: dict[str, Any], state: dict[str, Any], when: datetime) -> bytes:
    plan = export["plan"]
    tasks = _tasks(plan, FORMAT_RUNBOOK)
    generated = rb.datetime_text(when)
    body: list[str] = []
    for org_index, org in enumerate(plan):
        sections: list[tuple[str, list[dict[str, Any]]]] = []
        for task_index, (index, kind) in enumerate(tasks):
            if index != org_index or kind == META_TASK:
                continue
            entries: list[dict[str, Any]] = []
            for part in state.get("parts", []):
                if part["task"] == task_index and not part.get("meta"):
                    entries.extend(json.loads(await files.read(part["path"], location=EXPORT_LOCATION, scope=export["scope"])))
            entries.sort(key=lambda entry: entry["sort"])
            sections.append((kind, entries))
        body.append(rb.organization_html(org, sections, (state.get("unavailable") or {}).get(org["id"], []), generated))
    notices = []
    omitted = int(state.get("images_omitted") or 0)
    if omitted:
        notices.append(f"{omitted} image{'s were' if omitted != 1 else ' was'} not embedded (unavailable, or beyond the "
                       f"{RUNBOOK_MAX_IMAGES_BYTES // (1024 * 1024)} MB image limit for one runbook) and appear as placeholders.")
    names = [org["name"] for org in plan]
    title = runbook_file_name(names, when)[: -len(".html")]
    title_page = rb.title_page_html(names, generated, str(export.get("requested_by_name") or ""), notices)
    return rb.document_shell(title, title_page, body).encode("utf-8")


async def _store_file(path: str, content: bytes, content_type: str, scope: str | None) -> None:
    """Upload a finished file through a signed PUT; large bodies drop the SDK's inline write connection."""
    import httpx
    from urllib.parse import urljoin, urlparse

    signed = await files.get_signed_url(path, method="PUT", content_type=content_type, location=EXPORT_LOCATION, scope=scope)
    url = str(signed.get("url") if isinstance(signed, dict) else getattr(signed, "url", signed) or "")
    if not urlparse(url).netloc:
        base = str(getattr(context, "public_url", "") or "").rstrip("/")
        if not base:
            raise UserError("Bifrost did not provide a usable upload address")
        url = urljoin(f"{base}/", url.lstrip("/"))
    async with httpx.AsyncClient(timeout=httpx.Timeout(600.0, connect=20.0)) as client:
        response = await client.put(url, content=content, headers=signed_upload_headers(signed, content_type))
        response.raise_for_status()
    await complete_signed_upload(path=path, location=EXPORT_LOCATION, scope=scope, content_type=content_type,
                                 size_bytes=len(content), sha256=hashlib.sha256(content).hexdigest())


async def _get_export(export_id: str) -> dict[str, Any]:
    row = await tables.get(EXPORTS_TABLE, str(export_id or "").strip())
    if row is None:
        raise UserError("Export not found")
    return _data(row)


async def _save(export_id: str, changes: dict[str, Any]) -> None:
    await tables.update(EXPORTS_TABLE, export_id, {**changes, "updated_at": _now()})


async def _dispatch(export_id: str, generation: str, fmt: str = FORMAT_ZIP) -> None:
    ref = RUNBOOK_STEP_REF if fmt == FORMAT_RUNBOOK else STEP_REF
    execution_id = await workflows.execute(ref, input_data={"export_id": export_id, "generation": generation})
    current = await _get_export(export_id)
    if (current.get("state") or {}).get("generation") == generation:
        await _save(export_id, {"execution_id": execution_id})


def _may_view(data: dict[str, Any]) -> bool:
    if docs_access.caller_is_provider():
        return True
    own = _caller_org_id()
    return bool(own) and data.get("requester_organization_id") == own and all(org_id == own for org_id in data.get("organization_ids") or [])


def _new_row(fmt: str, org_ids: list[str], names: dict[str, str], kinds: list[str], plan: list[dict[str, Any]], *, include_passwords: bool,
             include_restricted: bool, requester_org: str, export_id: str, generation: str,
             retention_days: int = RETENTION_DEFAULT_DAYS) -> dict[str, Any]:
    user_id, requested_by_name = docs_access.audit_actor(context)
    created = _now()
    folder = "runbooks" if fmt == FORMAT_RUNBOOK else "exports"
    return {
        "format": fmt,
        "requested_by": user_id,
        "requested_by_name": requested_by_name,
        "requester_organization_id": requester_org,
        "organization_ids": org_ids,
        "organization_names": [names[org_id] for org_id in org_ids],
        "kinds": kinds,
        "include_passwords": bool(include_passwords),
        "include_restricted": include_restricted,
        "plan": plan,
        "prefix": f"{requester_org}/{folder}/{export_id}",
        "scope": requester_org,
        "status": "queued",
        "phase": "records",
        "state": {"generation": generation, "task_index": 0, "cursor": None, "page": 0, "parts": [], "counts": {}},
        "counts": {},
        "files_included": 0,
        "files_skipped": 0,
        "images_included": 0,
        "images_omitted": 0,
        "file_path": None,
        "file_name": None,
        "size_bytes": None,
        "execution_id": None,
        "created_at": created,
        "updated_at": created,
        "completed_at": None,
        "error": None,
        "retention_days": retention_days,
        # Unfinished jobs expire too, so an abandoned one cannot hold files forever; completion restarts the clock.
        "expires_at": _expiry(retention_days),
    }


@workflow(name="docs_export_start", description="Start an asynchronous CSV and file export for one or more organizations.", category="Bifrost Docs")
async def docs_export_start(organization_ids: list[str], kinds: list[str] | None = None, include_passwords: bool = False,
                            retention_days: int = RETENTION_DEFAULT_DAYS) -> dict[str, Any]:
    await docs_access.require_docs_admin("Exporting organizations")
    retention = normalize_retention_days(retention_days)
    org_ids = normalize_organization_ids(organization_ids)
    selected = normalize_kinds(kinds)
    if {"configurations", "flexible_assets"} & set(selected):
        await assets.require_ready()
    if include_passwords and "passwords" not in selected:
        raise UserError("Include the passwords kind to export password values")
    names = await _authorized_organizations(org_ids)
    plan = await build_plan(org_ids, selected, names)
    if include_passwords:
        await _require_password_access([org["id"] for org in plan])
    include_restricted = await docs_access.caller_is_docs_admin()
    requester_org = _caller_org_id()
    if not requester_org:
        raise UserError("No organization is available to hold this export")
    export_id = str(uuid.uuid4())
    generation = str(uuid.uuid4())
    data = _new_row(FORMAT_ZIP, org_ids, names, selected, plan, include_passwords=include_passwords, include_restricted=include_restricted,
                    requester_org=requester_org, export_id=export_id, generation=generation, retention_days=retention)
    await tables.insert(EXPORTS_TABLE, data, id=export_id)
    for org in plan:
        await _audit(org["id"], "export.requested", export_id, f"Requested an export of {org['name']}",
                     {"kinds": org["kinds"], "secrets_included": bool(include_passwords), "retention_days": retention})
        if include_passwords:
            await _audit(org["id"], "export.secrets_included", export_id, f"Requested decrypted password values in an export of {org['name']}")
    try:
        await _dispatch(export_id, generation)
    except Exception:
        await _save(export_id, {"status": "failed", "error": "The export could not be scheduled. Resume it to try again."})
        raise UserError("The export could not be scheduled; resume it from the export list") from None
    return public_export(export_id, data)


def _progress(state: dict[str, Any]) -> dict[str, Any]:
    return {"state": state, "counts": state.get("counts", {}), "files_included": state.get("files_included", 0), "files_skipped": state.get("files_skipped", 0),
            "images_included": state.get("images_included", 0), "images_omitted": state.get("images_omitted", 0)}


async def _delete_parts(parts: list[dict[str, Any]], scope: str | None) -> list[dict[str, Any]]:
    remaining = []
    for part in parts:
        try:
            await files.delete(part["path"], location=EXPORT_LOCATION, scope=scope)
        except Exception:
            remaining.append(part)
    return remaining


async def _advance(export_id: str, generation: str, fmt: str) -> dict[str, Any]:
    """One bounded step of an export or runbook job, holding the generation lease."""
    export = await _get_export(export_id)
    state = dict(export.get("state") or {})
    if not generation or state.get("generation") != generation or export.get("status") not in ACTIVE or export_format(export) != fmt:
        return {"id": export_id, "status": "superseded"}
    if any({"configurations", "flexible_assets"} & set(org.get("kinds") or []) for org in export.get("plan") or []):
        await assets.require_ready()
    noun = "runbook" if fmt == FORMAT_RUNBOOK else "export"
    execution_id = getattr(context, "execution_id", None)
    await _save(export_id, {"status": "running", **({"execution_id": str(execution_id)} if execution_id else {})})
    deadline = time.monotonic() + STEP_BUDGET_SECONDS
    plan = export["plan"]
    tasks = _tasks(plan, fmt)
    try:
        while state["task_index"] < len(tasks):
            if time.monotonic() >= deadline:
                state["generation"] = generation = str(uuid.uuid4())
                await _save(export_id, _progress(state))
                await _dispatch(export_id, state["generation"], fmt)
                return {"id": export_id, "status": "running"}
            if ((await _get_export(export_id)).get("state") or {}).get("generation") != generation:
                return {"id": export_id, "status": "superseded"}
            org_index, kind = tasks[state["task_index"]]
            page = runbook_page if fmt == FORMAT_RUNBOOK else export_page
            if await page(export, state, plan[org_index], kind):
                state.update(task_index=state["task_index"] + 1, cursor=None, page=0)
            await _save(export_id, _progress(state))
        await _save(export_id, {"status": "assembling", "phase": "assembling"})
        when = datetime.now(timezone.utc)
        if fmt == FORMAT_RUNBOOK:
            content = await assemble_runbook(export, state, when)
            file_name = runbook_file_name(export.get("organization_names") or [org["name"] for org in plan], when)
            file_path = f"{export['prefix']}/runbook-{when.strftime('%Y%m%d-%H%M%S')}.html"
            summaries = [{"counts": (state.get("counts") or {}).get(org["id"], {})} for org in plan]
            extra: dict[str, Any] = {"images_included": state.get("images_included", 0), "images_omitted": state.get("images_omitted", 0)}
        else:
            content, manifest = await assemble(export_id, export, state)
            file_name = f"bifrost-docs-export-{when.strftime('%Y%m%d-%H%M%S')}.zip"
            file_path = f"{export['prefix']}/{file_name}"
            summaries = manifest["organizations"]
            extra = {"files_included": manifest["files"]["included"]}
        content_type = "text/html; charset=utf-8" if fmt == FORMAT_RUNBOOK else "application/zip"
        await _store_file(file_path, content, content_type.split(";")[0], export["scope"])
        state["parts"] = await _delete_parts(state.get("parts", []), export["scope"])
        await _save(export_id, {"status": "completed", "phase": "complete", "state": state, "file_path": file_path, "file_name": file_name,
                                "size_bytes": len(content), "completed_at": when.isoformat(),
                                "expires_at": _expiry(int(export.get("retention_days") or RETENTION_DEFAULT_DAYS), when), **extra})
        if state["parts"]:
            logger.warning("Export job %s retained %d staging files for cleanup", export_id, len(state["parts"]))
        for org, summary in zip(plan, summaries):
            if fmt == FORMAT_RUNBOOK:
                await _audit(org["id"], "runbook.completed", export_id, f"Generated a runbook of {org['name']}", {"counts": summary["counts"]}, entity_type="runbook")
            else:
                await _audit(org["id"], "export.completed", export_id, f"Completed an export of {org['name']}",
                             {"counts": summary["counts"], "secrets_included": bool(export.get("include_passwords"))})
        return {"id": export_id, "status": "completed"}
    except Exception as exc:
        message = str(exc) if isinstance(exc, UserError) else f"The {noun} stopped unexpectedly ({type(exc).__name__}). Resume it to continue from its checkpoint."
        await _save(export_id, {"status": "failed", "error": message[:500], "state": state})
        return {"id": export_id, "status": "failed"}


@workflow(name="docs_export_step", description="Advance one checkpointed organization export by a bounded step.", category="Bifrost Docs")
async def docs_export_step(export_id: str, generation: str) -> dict[str, Any]:
    return await _advance(export_id, generation, FORMAT_ZIP)


async def _reconcile(export_id: str, data: dict[str, Any]) -> dict[str, Any]:
    if data.get("status") not in ACTIVE or not data.get("execution_id"):
        return data
    try:
        execution = await workflows.get(str(data["execution_id"]))
    except Exception:
        return data
    value = getattr(execution, "status", None)
    status = str(getattr(value, "value", value) or "").lower()
    if status in {"failed", "cancelled", "timeout", "timed_out"}:
        latest = await _get_export(export_id)
        if latest.get("status") in ACTIVE and latest.get("execution_id") == data.get("execution_id"):
            noun = "runbook" if export_format(latest) == FORMAT_RUNBOOK else "export"
            changes = {"status": "failed", "error": f"The {noun} worker stopped. Resume it to continue from its checkpoint."}
            await _save(export_id, changes)
            return {**latest, **changes}
    return data


@workflow(name="docs_export_list", description="List organization exports the caller may see, with progress.", category="Bifrost Docs")
async def docs_export_list(limit: int = 50) -> dict[str, Any]:
    await docs_access.require_docs_admin("Viewing exports")
    where = None if docs_access.caller_is_provider() else {"requester_organization_id": _caller_org_id() or "-"}
    page = await tables.query(EXPORTS_TABLE, where=where, order_by="created_at", order_dir="desc", limit=max(1, min(int(limit or 50), 200)))
    exports = []
    for row in page.documents or []:
        data = _data(row)
        if not _may_view(data) or export_format(data) != FORMAT_ZIP:
            continue
        if is_purgeable(data):
            await _purge(str(row.id), data)
            continue
        exports.append(public_export(str(row.id), await _reconcile(str(row.id), data)))
    return {"exports": exports, "kinds": list(KIND_ORDER), "can_include_passwords": True, **_retention_options()}


async def _viewable_export(export_id: str) -> dict[str, Any]:
    await docs_access.require_docs_admin("Managing exports")
    data = await _get_export(export_id)
    if not _may_view(data) or export_format(data) != FORMAT_ZIP:
        raise UserError("Export not found")
    return data


async def _signed_download(export_id: str, data: dict[str, Any]) -> str:
    signed = await files.get_signed_url(str(data["file_path"]), method="GET", location=EXPORT_LOCATION, scope=data.get("scope"), expires_in=300)
    return str(signed["url"])


@workflow(name="docs_export_download", description="Return a short-lived download link for a completed organization export.", category="Bifrost Docs")
async def docs_export_download(export_id: str) -> dict[str, Any]:
    data = await _viewable_export(export_id)
    if data.get("include_passwords"):
        await _require_password_access(list(data.get("organization_ids") or []))
    if is_expired(data):
        raise UserError("This export has expired. Start a new one.")
    if data.get("status") != "completed" or not data.get("file_path"):
        raise UserError("This export is not ready to download")
    url = await _signed_download(export_id, data)
    for org_id in data.get("organization_ids") or []:
        await _audit(org_id, "export.download_link_issued", str(export_id), "Export download link issued",
                     {"secrets_included": bool(data.get("include_passwords"))})
    return {"url": url, "file_name": data.get("file_name")}


async def _resume(export_id: str, data: dict[str, Any]) -> dict[str, Any]:
    if data.get("status") != "failed":
        raise UserError(f"Only a failed {'runbook' if export_format(data) == FORMAT_RUNBOOK else 'export'} can be resumed")
    if is_expired(data):
        raise UserError(f"This {'runbook' if export_format(data) == FORMAT_RUNBOOK else 'export'} has expired. Start a new one.")
    state = dict(data.get("state") or {})
    state["generation"] = str(uuid.uuid4())
    changes = {"status": "queued", "error": None, "state": state,
               "expires_at": _expiry(int(data.get("retention_days") or RETENTION_DEFAULT_DAYS))}
    await _save(export_id, changes)
    await _dispatch(export_id, state["generation"], export_format(data))
    return public_export(export_id, {**data, **changes})


@workflow(name="docs_export_resume", description="Resume a failed organization export from its last checkpoint.", category="Bifrost Docs")
async def docs_export_resume(export_id: str) -> dict[str, Any]:
    data = await _viewable_export(export_id)
    if data.get("include_passwords"):
        await _require_password_access(list(data.get("organization_ids") or []))
    return await _resume(export_id, data)


async def _delete(export_id: str, data: dict[str, Any]) -> None:
    state = {**(data.get("state") or {}), "generation": str(uuid.uuid4())}
    file_path = data.get("file_path")
    scope = data.get("scope")
    # Revoke the worker lease before attempting storage cleanup.
    await _save(export_id, {"status": "cancelled", "state": state})
    state["parts"] = await _delete_parts(state.get("parts", []), scope)
    if file_path:
        try:
            await files.delete(str(file_path), location=EXPORT_LOCATION, scope=scope)
        except Exception:
            pass
        else:
            file_path = None
    if state["parts"] or file_path:
        message = "Some files could not be deleted. Try again."
        await _save(export_id, {"state": state, "file_path": file_path, "error": message})
        raise UserError(message)
    await tables.delete_document(EXPORTS_TABLE, str(export_id))


def _retention_options() -> dict[str, Any]:
    return {"retention": {"min_days": RETENTION_MIN_DAYS, "max_days": RETENTION_MAX_DAYS, "default_days": RETENTION_DEFAULT_DAYS}}


async def _purge(export_id: str, data: dict[str, Any]) -> bool:
    """Delete an expired job and its files, with an audit event per organization. Never raises."""
    try:
        await _delete(export_id, data)
    except Exception:
        logger.warning("Cleanup failed for expired export job %s", export_id)
        return False
    runbook = export_format(data) == FORMAT_RUNBOOK
    for org_id in data.get("organization_ids") or []:
        try:
            await _audit(org_id, "runbook.expired" if runbook else "export.expired", export_id,
                         f"{'Runbook' if runbook else 'Export'} expired and its file was deleted",
                         {"retention_days": data.get("retention_days") or RETENTION_DEFAULT_DAYS,
                          "secrets_included": bool(data.get("include_passwords"))},
                         entity_type="runbook" if runbook else "export")
        except Exception:
            pass
    return True


@workflow(name="docs_exports_purge_expired", description="Delete expired exports and runbooks and their stored files. Runs on a schedule.",
          category="Bifrost Docs")
async def docs_exports_purge_expired(dry_run: bool = False) -> dict[str, Any]:
    now = datetime.now(timezone.utc)
    expired: list[tuple[str, dict[str, Any]]] = []
    scanned = 0
    cursor = ""
    while True:
        page = await tables.query(EXPORTS_TABLE, after_document_id=cursor, limit=500, skip_count=True)
        rows = list(page.documents or [])
        for row in rows:
            scanned += 1
            data = _data(row)
            if is_purgeable(data, now):
                expired.append((str(row.id), data))
        if len(rows) < 500:
            break
        cursor = str(rows[-1].id)
    purged = 0
    failed_ids: list[str] = []
    if not dry_run:
        for export_id, data in expired:
            if await _purge(export_id, data):
                purged += 1
            else:
                failed_ids.append(export_id)
    return {"scanned": scanned, "expired": len(expired), "purged": purged, "dry_run": dry_run,
            "ids": [export_id for export_id, _ in expired][:200],
            "failed": len(failed_ids), "failed_ids": failed_ids[:200]}


@workflow(name="docs_export_delete", description="Cancel or delete an organization export and its stored files.", category="Bifrost Docs")
async def docs_export_delete(export_id: str) -> dict[str, Any]:
    data = await _viewable_export(export_id)
    await _delete(export_id, data)
    for org_id in data.get("organization_ids") or []:
        await _audit(org_id, "export.deleted", str(export_id), "Deleted an organization export")
    return {"id": export_id, "deleted": True}


# ---------------------------------------------------------------- runbook workflows (any Docs role)


def normalize_filter_keys(values: Any, org_ids: list[str]) -> dict[str, list[str]] | None:
    """``["<org id>:<id>", ...]`` -> {org id: [ids]}; None when no filter was chosen."""
    if values is None:
        return None
    if isinstance(values, str):
        values = [values]
    if not isinstance(values, (list, tuple)):
        raise UserError("Filters must be lists of organization-scoped IDs")
    chosen: dict[str, list[str]] = {}
    for value in values:
        org_id, separator, item = str(value or "").partition(":")
        if not separator or org_id not in org_ids:
            continue
        chosen.setdefault(org_id, [])
        if item.strip() not in chosen[org_id]:
            chosen[org_id].append(item.strip())
    return chosen if values else None


@workflow(name="docs_runbook_start", description="Start generating a printable HTML runbook for one or more organizations.", category="Bifrost Docs")
async def docs_runbook_start(organization_ids: list[str], kinds: list[str] | None = None, folder_ids: list[str] | None = None,
                             asset_type_ids: list[str] | None = None, retention_days: int = RETENTION_DEFAULT_DAYS) -> dict[str, Any]:
    """Any Docs role may generate a runbook of what it can see. Password values are never included."""
    await docs_access.require_docs_user("Generating a runbook")
    retention = normalize_retention_days(retention_days)
    org_ids = normalize_organization_ids(organization_ids)
    selected = normalize_kinds(kinds, RUNBOOK_KIND_ORDER)
    if {"configurations", "flexible_assets"} & set(selected):
        await assets.require_ready()
    folders = normalize_filter_keys(folder_ids, org_ids)
    asset_types = normalize_filter_keys(asset_type_ids, org_ids)
    try:
        names = await _authorized_organizations(org_ids)
    except UserError:
        raise UserError("You can generate runbooks only for organizations you can see") from None
    plan = await build_plan(org_ids, selected, names)
    for org in plan:
        # Unfiled documents ("") stay selectable; an organization the filter does not mention gets no documents.
        org["folder_ids"] = None if folders is None else folders.get(org["id"], [])
        org["asset_type_filter"] = None if asset_types is None else asset_types.get(org["id"], [])
    include_restricted = await docs_access.caller_is_docs_admin()
    requester_org = _caller_org_id()
    if not requester_org:
        raise UserError("No organization is available to hold this runbook")
    export_id = str(uuid.uuid4())
    generation = str(uuid.uuid4())
    data = _new_row(FORMAT_RUNBOOK, org_ids, names, selected, plan, include_passwords=False, include_restricted=include_restricted,
                    requester_org=requester_org, export_id=export_id, generation=generation, retention_days=retention)
    await tables.insert(EXPORTS_TABLE, data, id=export_id)
    for org in plan:
        await _audit(org["id"], "runbook.requested", export_id, f"Requested a runbook of {org['name']}", {"kinds": org["kinds"]}, entity_type="runbook")
    try:
        await _dispatch(export_id, generation, FORMAT_RUNBOOK)
    except Exception:
        await _save(export_id, {"status": "failed", "error": "The runbook could not be scheduled. Resume it to try again."})
        raise UserError("The runbook could not be scheduled; resume it from the runbook list") from None
    return public_export(export_id, data)


@workflow(name="docs_runbook_step", description="Advance one checkpointed runbook by a bounded step.", category="Bifrost Docs")
async def docs_runbook_step(export_id: str, generation: str) -> dict[str, Any]:
    return await _advance(export_id, generation, FORMAT_RUNBOOK)


async def _viewable_runbook(export_id: str) -> tuple[dict[str, Any], bool]:
    """Docs Administrators manage every runbook in their scope; everyone else only their own."""
    await docs_access.require_docs_user("Managing runbooks")
    row = await tables.get(EXPORTS_TABLE, str(export_id or "").strip())
    if row is None:
        raise UserError("Runbook not found")
    data = _data(row)
    is_admin = await docs_access.caller_is_docs_admin()
    user_id, _ = docs_access._identity()
    if export_format(data) != FORMAT_RUNBOOK or not _may_view(data) or (not is_admin and data.get("requested_by") != user_id):
        raise UserError("Runbook not found")
    return data, is_admin


@workflow(name="docs_runbook_list", description="List runbooks the caller may see, with progress.", category="Bifrost Docs")
async def docs_runbook_list(limit: int = 50) -> dict[str, Any]:
    await docs_access.require_docs_user("Viewing runbooks")
    is_admin = await docs_access.caller_is_docs_admin()
    user_id, _ = docs_access._identity()
    where: dict[str, Any] = {"format": FORMAT_RUNBOOK}
    if not docs_access.caller_is_provider():
        where["requester_organization_id"] = _caller_org_id() or "-"
    if not is_admin:
        where["requested_by"] = user_id or "-"
    page = await tables.query(EXPORTS_TABLE, where=where, order_by="created_at", order_dir="desc", limit=max(1, min(int(limit or 50), 200)))
    runbooks = []
    for row in page.documents or []:
        data = _data(row)
        if export_format(data) != FORMAT_RUNBOOK or not _may_view(data) or (not is_admin and data.get("requested_by") != user_id):
            continue
        if is_purgeable(data):
            await _purge(str(row.id), data)
            continue
        runbooks.append(public_export(str(row.id), await _reconcile(str(row.id), data)))
    return {"runbooks": runbooks, "kinds": list(RUNBOOK_KIND_ORDER), "is_admin": is_admin, **_retention_options()}


@workflow(name="docs_runbook_download", description="Return a short-lived link to a completed runbook HTML file.", category="Bifrost Docs")
async def docs_runbook_download(export_id: str) -> dict[str, Any]:
    data, _ = await _viewable_runbook(export_id)
    if is_expired(data):
        raise UserError("This runbook has expired. Generate a new one.")
    if data.get("status") != "completed" or not data.get("file_path"):
        raise UserError("This runbook is not ready to download")
    url = await _signed_download(export_id, data)
    for org_id in data.get("organization_ids") or []:
        await _audit(org_id, "runbook.download_link_issued", str(export_id), "Runbook download link issued", entity_type="runbook")
    return {"url": url, "file_name": data.get("file_name")}


@workflow(name="docs_runbook_resume", description="Resume a failed runbook from its last checkpoint.", category="Bifrost Docs")
async def docs_runbook_resume(export_id: str) -> dict[str, Any]:
    data, _ = await _viewable_runbook(export_id)
    return await _resume(export_id, data)


@workflow(name="docs_runbook_delete", description="Cancel or delete a runbook and its stored file.", category="Bifrost Docs")
async def docs_runbook_delete(export_id: str) -> dict[str, Any]:
    data, _ = await _viewable_runbook(export_id)
    await _delete(export_id, data)
    for org_id in data.get("organization_ids") or []:
        await _audit(org_id, "runbook.deleted", str(export_id), "Deleted a runbook", entity_type="runbook")
    return {"id": export_id, "deleted": True}
