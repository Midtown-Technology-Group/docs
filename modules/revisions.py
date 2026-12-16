"""Revision history for documents and records.

Every edit made through a Docs workflow first stores the record's tracked
fields as a revision row in ``docs-revisions``. Restoring a revision stores the
current state as a new revision, so a restore can itself be undone. Password
revisions keep the sealed secret columns (bound to the same row, so they stay
decryptable) but never return them to a caller. The table is read and written
only by workflows, which check access to the underlying record.
"""

from __future__ import annotations

import uuid
from datetime import datetime, timezone
from typing import Any

from bifrost import context, tables

from modules import assets, docs_access

REVISIONS_TABLE = "docs-revisions"
KEEP_PER_RECORD = 50
SECRET_FIELDS = ("secret_algorithm", "secret_key_version", "secret_nonce", "secret_ciphertext", "has_password", "has_totp", "has_notes")

# kind -> (table, tracked fields). Edit and restore touch only these fields.
TRACKED: dict[str, tuple[str, tuple[str, ...]]] = {
    "documents": ("docs-documents", ("name", "content", "folder_id", "version_label", "owner", "last_reviewed_at", "next_review_at")),
    "configurations": (assets.ASSETS_TABLE, ("name", "traits", "is_enabled")),
    "locations": ("docs-locations", ("name", "notes", "address_1", "address_2", "city", "region", "postal_code", "country", "phone")),
    "domains": ("docs-domains", ("name", "registrar_name", "expires_on", "notes")),
    "ssl-certificates": ("docs-ssl-certificates", ("name", "host", "issued_by", "valid_until", "notes")),
    "flexible-assets": (assets.ASSETS_TABLE, ("name", "flexible_asset_type_id", "traits", "is_enabled")),
    "passwords": ("docs-passwords", ("name", "username", "url", "category_name", "folder_id", *SECRET_FIELDS)),
}

FIELD_LABELS = {
    "name": "Name", "content": "Content", "folder_id": "Folder", "version_label": "Version label", "owner": "Owner", "last_reviewed_at": "Last reviewed", "next_review_at": "Next review", "hostname": "Hostname", "serial_number": "Serial number", "asset_tag": "Asset tag",
    "manufacturer_name": "Manufacturer", "model_name": "Model", "ip_address": "IP address", "mac_address": "MAC address", "notes": "Notes",
    "configuration_type_name": "Type", "configuration_status_name": "Status", "warranty_expires_at": "Warranty expires", "address_1": "Address",
    "address_2": "Address line 2", "city": "City", "region": "Region", "postal_code": "Postal code", "country": "Country", "phone": "Phone",
    "registrar_name": "Registrar", "expires_on": "Expires", "host": "Host", "issued_by": "Issued by", "valid_until": "Valid until",
    "is_enabled": "Enabled", "primary_ip": "Primary IP", "interfaces": "Interfaces",
    "installed_at": "Installed", "purchased_at": "Purchased",
    "flexible_asset_type_id": "Asset type", "traits": "Fields", "username": "Username", "url": "URL", "category_name": "Category",
}


def tracked(kind: str) -> tuple[str, tuple[str, ...]]:
    if kind not in TRACKED:
        raise ValueError(f"No revision history for {kind}")
    return TRACKED[kind]


def snapshot(kind: str, data: dict[str, Any]) -> dict[str, Any]:
    _, fields = tracked(kind)
    values = {field: data.get(field) for field in fields}
    if "is_enabled" in fields and values["is_enabled"] is None:
        values["is_enabled"] = True
    return values


def changed_fields(kind: str, before: dict[str, Any], after: dict[str, Any]) -> list[str]:
    """Human labels of the fields that differ; secret columns collapse to one "Password value"."""
    _, fields = tracked(kind)
    before, after = snapshot(kind, before), snapshot(kind, after)
    labels: list[str] = []
    secret_changed = False
    for field in fields:
        if kind == "configurations" and field == "traits":
            old = before.get("traits") if isinstance(before.get("traits"), dict) else {}
            new = after.get("traits") if isinstance(after.get("traits"), dict) else {}
            for key in assets.CONFIGURATION_FIELDS:
                if old.get(key) != new.get(key) or (key in old) != (key in new):
                    labels.append(FIELD_LABELS.get(key, key))
            continue
        if before.get(field) == after.get(field):
            continue
        if field in SECRET_FIELDS:
            secret_changed = True
        else:
            labels.append(FIELD_LABELS.get(field, field))
    if secret_changed:
        labels.append("Password value")
    return labels


def public_values(kind: str, values: dict[str, Any]) -> dict[str, Any]:
    """Snapshot values safe to show: secret columns removed."""
    return {key: value for key, value in values.items() if key not in SECRET_FIELDS and key in tracked(kind)[1]}


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


async def record(kind: str, record_id: str, organization_id: str, before: dict[str, Any], action: str = "edit") -> str:
    """Store ``before`` (the record's state prior to a change) as a revision and prune old ones."""
    user_id, _ = docs_access._identity()
    revision_id = str(uuid.uuid4())
    await tables.insert(REVISIONS_TABLE, {
        "organization_id": organization_id,
        "kind": kind,
        "record_id": record_id,
        "action": action,
        "created_at": _now(),
        "actor_id": user_id or None,
        "actor_name": str(getattr(context, "name", None) or getattr(context, "email", None) or "") or None,
        "values": snapshot(kind, before),
    }, id=revision_id, scope=organization_id)
    await _prune(kind, record_id, organization_id)
    return revision_id


async def get(revision_id: str) -> dict[str, Any] | None:
    row = await tables.get(REVISIONS_TABLE, revision_id) if revision_id else None
    return dict(row.data) if row is not None and isinstance(row.data, dict) else None


async def history(kind: str, record_id: str, organization_id: str) -> list[tuple[str, dict[str, Any]]]:
    page = await tables.query(REVISIONS_TABLE, where={"kind": kind, "record_id": record_id, "organization_id": organization_id},
                              order_by="created_at", order_dir="desc", limit=KEEP_PER_RECORD + 25, scope=organization_id)
    return [(str(row.id), row.data if isinstance(row.data, dict) else {}) for row in page.documents or []]


async def _prune(kind: str, record_id: str, organization_id: str) -> None:
    rows = await history(kind, record_id, organization_id)
    stale = [row_id for row_id, _ in rows[KEEP_PER_RECORD:]]
    for row_id in stale:
        await tables.delete_document(REVISIONS_TABLE, row_id, scope=organization_id)
