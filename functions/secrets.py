"""Encrypted Docs secrets: key setup, IT Glue backfill, audited reveal, and native edits."""

from __future__ import annotations

import asyncio
import csv
import io
import base64
import os
import re
import time
import zipfile
from datetime import datetime, timezone
from pathlib import PurePosixPath
from typing import Any

from bifrost import UserError, context, integrations, tables, workflow

from functions.export_recovery import _open_archive, _source_api
from modules import assets, revisions
from modules.docs_access import caller_is_provider, require_docs_admin, require_editor, require_type, require_unrestricted_or_admin
from modules.docs_secrets import decrypt_with, encrypt_with, initialize_keyring, load_keyring, totp_code
from modules.itglue_api import ITGlueClient, ITGlueError, attributes
from modules.migration_core import flexible_asset_secret_refs

PASSWORDS_TABLE = "docs-passwords"
AUDIT_TABLE = "docs-audit-events"


def _data(row: Any) -> dict[str, Any]:
    value = getattr(row, "data", None)
    return value if isinstance(value, dict) else {}


def _caller_org_id() -> str:
    return str(getattr(context, "org_id", "") or "")


async def _audit(organization_id: str, event_type: str, entity_id: str, summary: str, metadata: dict[str, Any] | None = None) -> None:
    await tables.insert(AUDIT_TABLE, {
        "organization_id": organization_id,
        "event_type": event_type,
        "entity_type": "password",
        "entity_id": entity_id,
        "summary": summary,
        "actor": str(getattr(context, "user_id", None) or "workflow"),
        "actor_name": str(getattr(context, "name", None) or getattr(context, "email", None) or "") or None,
        "occurred_at": datetime.now(timezone.utc).isoformat(),
        "metadata": metadata or {},
    })


async def _authorized_password(password_id: str) -> tuple[str, dict[str, Any]]:
    row_id = str(password_id or "").strip()
    if not row_id:
        raise UserError("password_id is required")
    row = await tables.get(PASSWORDS_TABLE, row_id)
    if row is None:
        raise UserError("Password not found")
    data = _data(row)
    organization_id = str(data.get("organization_id") or "")
    if not organization_id:
        raise UserError("Password is missing its organization")
    if not caller_is_provider() and organization_id != _caller_org_id():
        raise UserError("Password not found")
    await require_unrestricted_or_admin(data, "This password")
    await require_type(organization_id, "passwords")
    return row_id, data


@workflow(name="docs_secrets_initialize", description="Create the Docs secret encryption key once.", category="Bifrost Docs")
async def docs_secrets_initialize() -> dict[str, Any]:
    await require_docs_admin("Initializing the Docs secret key")
    if not caller_is_provider():
        raise UserError("Only provider administrators manage the Docs secret key")
    return await initialize_keyring()


@workflow(name="docs_reveal_secret", description="Reveal one password, its notes, or its current one-time code, with an audit event.", category="Bifrost Docs")
async def docs_reveal_secret(password_id: str, field: str = "password") -> dict[str, Any]:
    if field not in {"password", "otp"}:
        raise UserError("field must be password or otp")
    row_id, data = await _authorized_password(password_id)
    organization_id = str(data["organization_id"])
    secret = decrypt_with(await load_keyring(), organization_id, PASSWORDS_TABLE, row_id, data)
    if field == "otp":
        seed = secret.get("otp_secret")
        if not seed:
            raise UserError("This password has no stored one-time password seed")
        code, remaining = totp_code(seed)
        await _audit(organization_id, "secret.otp_revealed", row_id, f"Revealed one-time code for {data.get('name') or 'password'}")
        return {"otp_code": code, "expires_in": remaining}
    await _audit(organization_id, "secret.revealed", row_id, f"Revealed password for {data.get('name') or 'password'}")
    return {"password": secret.get("password", ""), "notes": secret.get("notes", ""), "has_otp": bool(secret.get("otp_secret"))}


@workflow(name="docs_set_password_secret", description="Set or clear a password's encrypted value, notes, or one-time password seed.", category="Bifrost Docs")
async def docs_set_password_secret(password_id: str, password: str | None = None, notes: str | None = None, otp_secret: str | None = None) -> dict[str, Any]:
    await require_editor("Changing a password")
    row_id, data = await _authorized_password(password_id)
    organization_id = str(data["organization_id"])
    keyring = await load_keyring()
    current = decrypt_with(keyring, organization_id, PASSWORDS_TABLE, row_id, data)
    for key, value in (("password", password), ("notes", notes), ("otp_secret", otp_secret)):
        if value is not None:
            current[key] = value.strip() if key == "otp_secret" else value
    if current.get("otp_secret"):
        totp_code(current["otp_secret"])  # validate the seed before storing it
    sealed = encrypt_with(keyring, organization_id, PASSWORDS_TABLE, row_id, current)
    # Keep the previous sealed value so an overwritten password can be restored (never shown).
    await revisions.record("passwords", row_id, organization_id, data)
    await tables.update(PASSWORDS_TABLE, row_id, {**sealed, "has_password": bool(current.get("password")), "has_totp": bool(current.get("otp_secret")), "has_notes": bool(current.get("notes"))}, scope=organization_id)
    await _audit(organization_id, "secret.updated", row_id, f"Updated secret for {data.get('name') or 'password'}", {"fields": [k for k, v in (("password", password), ("notes", notes), ("otp_secret", otp_secret)) if v is not None]})
    return {"password_id": row_id, "has_password": bool(current.get("password")), "has_totp": bool(current.get("otp_secret"))}


@workflow(name="docs_secrets_backfill", description="Encrypt IT Glue password values for rows imported before secrets were stored.", category="Bifrost Docs Migration")
async def docs_secrets_backfill(after_id: str = "", budget_seconds: int = 240, force: bool = False) -> dict[str, Any]:
    await require_docs_admin("Backfilling secrets")
    if not caller_is_provider():
        raise UserError("Only provider administrators backfill secrets")
    await initialize_keyring()
    keyring = await load_keyring()
    deadline = time.monotonic() + max(10, min(int(budget_seconds), 1500))
    clients: dict[str, Any] = {}
    cursor = after_id or ""
    stats = {"scanned": 0, "encrypted": 0, "already": 0, "native": 0, "missing_source": 0, "errors": 0, "with_otp": 0, "otp_enabled_without_seed": 0}
    try:
        while time.monotonic() < deadline:
            page = await tables.query(PASSWORDS_TABLE, after_document_id=cursor, limit=100, skip_count=True)
            rows = list(page.documents or [])
            for row in rows:
                stats["scanned"] += 1
                data = _data(row)
                if data.get("source_system") != "itglue" or not data.get("source_id"):
                    stats["native"] += 1
                    continue
                if data.get("secret_ciphertext") and not force:
                    stats["already"] += 1
                    continue
                organization_id = str(data.get("organization_id") or "")
                if organization_id not in clients:
                    connection = await integrations.get("IT Glue", scope=organization_id)
                    api_key = connection.config.get("api_key") if connection else None
                    clients[organization_id] = ITGlueClient(str(api_key), base_url=str(connection.config.get("base_url") or "https://api.itglue.com")) if api_key else None
                client = clients[organization_id]
                if client is None:
                    stats["errors"] += 1
                    continue
                try:
                    detail = await client.get_document(f"/passwords/{data['source_id']}", params={"show_password": "true"})
                except ITGlueError as exc:
                    stats["missing_source" if exc.status_code == 404 else "errors"] += 1
                    continue
                attrs = attributes(detail.get("data") or {})
                payload = {"password": attrs.get("password"), "notes": attrs.get("notes"), "otp_secret": attrs.get("otp-secret") or attrs.get("otp_secret")}
                otp_enabled = bool(attrs.get("otp-enabled") or attrs.get("otp_enabled"))
                stats["with_otp"] += int(bool(payload["otp_secret"]))
                stats["otp_enabled_without_seed"] += int(otp_enabled and not payload["otp_secret"])
                sealed = encrypt_with(keyring, organization_id, PASSWORDS_TABLE, str(row.id), payload)
                await tables.update(PASSWORDS_TABLE, str(row.id), {**sealed, "has_password": bool(payload["password"]), "has_totp": bool(payload["otp_secret"]), "itglue_otp_enabled": otp_enabled, "has_notes": bool(payload["notes"])}, scope=organization_id)
                stats["encrypted"] += 1
            if len(rows) < 100:
                return {"done": True, "next_after_id": None, **stats}
            cursor = str(rows[-1].id)
        return {"done": False, "next_after_id": cursor, **stats}
    finally:
        for client in clients.values():
            if client is not None:
                await client.__aexit__(None, None, None)


FLEXIBLE_ASSETS_TABLE = assets.ASSETS_TABLE


@workflow(name="docs_link_asset_passwords", description="Link custom asset password fields to their imported passwords so they can be revealed (rows imported before the link was stored).", category="Bifrost Docs Migration")
async def docs_link_asset_passwords(after_id: str = "", budget_seconds: int = 600, force: bool = False) -> dict[str, Any]:
    await require_docs_admin("Linking asset passwords")
    if not caller_is_provider():
        raise UserError("Only provider administrators link asset passwords")
    await assets.require_ready()
    deadline = time.monotonic() + max(10, min(int(budget_seconds), 1500))
    clients: dict[str, Any] = {}
    cursor = after_id or ""
    stats = {"scanned": 0, "linked": 0, "fields": 0, "already": 0, "no_secrets": 0, "missing_source": 0, "errors": 0}
    try:
        while time.monotonic() < deadline:
            page = await tables.query(FLEXIBLE_ASSETS_TABLE, where=assets.asset_where("flexible-assets"), after_document_id=cursor, limit=100, skip_count=True)
            rows = list(page.documents or [])
            for row in rows:
                stats["scanned"] += 1
                data = _data(row)
                secret_fields = data.get("secret_fields") if isinstance(data.get("secret_fields"), list) else []
                if not secret_fields or data.get("source_system") != "itglue" or not data.get("source_id"):
                    stats["no_secrets"] += 1
                    continue
                if data.get("secret_refs") and not force:
                    stats["already"] += 1
                    continue
                organization_id = str(data.get("organization_id") or "")
                if organization_id not in clients:
                    connection = await integrations.get("IT Glue", scope=organization_id)
                    api_key = connection.config.get("api_key") if connection else None
                    clients[organization_id] = ITGlueClient(str(api_key), base_url=str(connection.config.get("base_url") or "https://api.itglue.com")) if api_key else None
                client = clients[organization_id]
                if client is None:
                    stats["errors"] += 1
                    continue
                try:
                    detail = await client.get_document(f"/flexible_assets/{data['source_id']}")
                except ITGlueError as exc:
                    stats["missing_source" if exc.status_code == 404 else "errors"] += 1
                    continue
                refs = flexible_asset_secret_refs(attributes(detail.get("data") or {}).get("traits"), secret_fields)
                await tables.update(FLEXIBLE_ASSETS_TABLE, str(row.id), {"secret_refs": refs}, scope=organization_id)
                stats["linked"] += 1
                stats["fields"] += len(refs)
            if len(rows) < 100:
                return {"done": True, "next_after_id": None, **stats}
            cursor = str(rows[-1].id)
        return {"done": False, "next_after_id": cursor, **stats}
    finally:
        for client in clients.values():
            if client is not None:
                await client.__aexit__(None, None, None)


# IT Glue's API never returns OTP seeds (`/passwords/{id}/otp` gives only the
# current code); its account export does, in passwords.csv's `otp_secret` column.
EXPORT_POLL_SECONDS = 5
EXPORT_WAIT_SECONDS = 900
MAX_PASSWORDS_CSV_BYTES = 64 * 1024 * 1024


def normalize_otp_seed(value: str) -> str:
    seed = "".join(str(value or "").split()).upper().rstrip("=")
    if len(seed) < 16 or not re.fullmatch(r"[A-Z2-7]+", seed):
        raise ValueError("not a base32 seed")
    totp_code(seed)
    return seed


def read_export_otp_seeds(archive: zipfile.ZipFile, password: bytes, wanted: set[str]) -> dict[str, str]:
    """Return {IT Glue password ID: seed} for the wanted IDs from passwords.csv."""
    members = [member for member in archive.infolist() if PurePosixPath(member.filename).name.lower() == "passwords.csv"]
    if len(members) != 1:
        raise UserError("The IT Glue export has no single passwords.csv")
    if members[0].file_size > MAX_PASSWORDS_CSV_BYTES:
        raise UserError("The IT Glue export's passwords.csv is too large")
    with archive.open(members[0], pwd=password) as source:
        text = io.TextIOWrapper(source, encoding="utf-8-sig", newline="")
        seeds: dict[str, str] = {}
        for record in csv.DictReader(text):
            source_id = str(record.get("id") or "").strip()
            if source_id in wanted and (record.get("otp_secret") or "").strip():
                try:
                    seeds[source_id] = normalize_otp_seed(record["otp_secret"])
                except ValueError:
                    continue
        return seeds


@workflow(name="docs_import_otp_seeds", description="Import one-time password seeds for one organization from an encrypted IT Glue export.", category="Bifrost Docs Migration")
async def docs_import_otp_seeds(organization_id: str, force: bool = False) -> dict[str, Any]:
    """Create a scoped, password-protected IT Glue export, read only passwords.csv
    over HTTP ranges, seal each seed into its password's ciphertext, then delete
    the export. Seeds are never returned, logged or written to disk."""
    await require_docs_admin()
    if not caller_is_provider():
        raise UserError("Importing one-time password seeds requires a provider Docs Administrator")
    org = str(organization_id or "").strip()
    if not org:
        raise UserError("organization_id is required")
    targets: dict[str, Any] = {}
    offset = 0
    while True:
        page = await tables.query(PASSWORDS_TABLE, where={"organization_id": org, "source_system": "itglue"}, limit=500, offset=offset)
        for row in page.documents:
            data = _data(row)
            if data.get("source_id") and (force or (data.get("itglue_otp_enabled") and not data.get("has_totp"))):
                targets[str(data["source_id"])] = row
        if len(page.documents) < 500:
            break
        offset += 500
    stats = {"organization_id": org, "candidates": len(targets), "imported": 0, "not_in_export": 0, "export_seconds": 0}
    if not targets:
        return stats
    connection = await integrations.get("IT Glue", scope=org)
    if connection is None or not connection.config.get("api_key") or not getattr(connection, "entity_id", None):
        raise UserError("This organization has no IT Glue mapping")
    zip_password = base64.urlsafe_b64encode(os.urandom(32)).decode().rstrip("=")
    created = await _source_api(connection, "POST", "/exports", {"data": {"type": "exports", "attributes": {
        "organization-id": int(connection.entity_id), "zip-password": zip_password, "include-logs": False,
        "include-passwords": True, "core-assets-types": ["passwords"], "all-flexible-assets": False, "flexible-assets-types": [],
    }}})
    export_id = str((created.get("data") or {}).get("id") or "")
    if not export_id:
        raise UserError("IT Glue did not return an export ID")
    started = time.monotonic()
    try:
        url = ""
        while time.monotonic() - started < EXPORT_WAIT_SECONDS:
            attrs = attributes((await _source_api(connection, "GET", f"/exports/{export_id}")).get("data") or {})
            url = str(attrs.get("download_url") or "")
            if url:
                break
            await asyncio.sleep(EXPORT_POLL_SECONDS)
        if not url:
            raise UserError("The IT Glue export did not finish in time; run the import again")
        stats["export_seconds"] = int(time.monotonic() - started)

        def read() -> dict[str, str]:
            reader, archive = _open_archive(url, connection)
            try:
                return read_export_otp_seeds(archive, zip_password.encode(), set(targets))
            finally:
                archive.close()
                reader.close()
        seeds = await asyncio.to_thread(read)
    finally:
        await _source_api(connection, "DELETE", f"/exports/{export_id}")
    keyring = await load_keyring()
    for source_id, row in targets.items():
        seed = seeds.get(source_id)
        if not seed:
            stats["not_in_export"] += 1
            continue
        data = _data(row)
        payload = decrypt_with(keyring, org, PASSWORDS_TABLE, str(row.id), data)
        payload["otp_secret"] = seed
        sealed = encrypt_with(keyring, org, PASSWORDS_TABLE, str(row.id), payload)
        await tables.update(PASSWORDS_TABLE, str(row.id), {**sealed, "has_totp": True, "itglue_otp_enabled": True}, scope=org)
        await _audit(org, "secret.otp_imported", str(row.id), f"Imported the one-time password seed for {data.get('name') or 'a password'} from an IT Glue export")
        stats["imported"] += 1
    return stats
