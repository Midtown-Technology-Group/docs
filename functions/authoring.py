"""Tenant-safe native Bifrost Docs authoring tools for documentation agents.

These tools create only Bifrost-authored records.  They deliberately do not
modify the migration ownership or merge behavior of IT Glue-backed rows.
"""

from __future__ import annotations

import base64
import binascii
import re
import uuid
from datetime import datetime, timezone
from typing import Any, Mapping
from urllib.parse import parse_qs, urlparse

from bifrost import UserError, context, files, tables, tool

from functions.attachments import docs_delete_attachment, docs_register_attachment
from functions.file_grants import docs_ensure_file_grant
from functions.indexing import sync_document_index
from modules import docs_access, revisions
from modules.docs_access import caller_is_docs_admin, require_editor, require_unrestricted_or_admin
from modules.document_metadata import METADATA_FIELDS, normalize as normalize_metadata
from modules.indexing_core import contains_secret_like_text
from modules.migration_core import safe_file_name
from modules.record_references import validate_document_references


DOCUMENTS_TABLE = "docs-documents"
FOLDERS_TABLE = "docs-document-folders"
AUDIT_TABLE = "docs-audit-events"
SOURCE_SYSTEM = "bifrost"
_FOLDER_UNSET = "__bifrost_docs_folder_id_omitted__"
_MAX_TITLE_CHARS = 240
_MAX_CONTENT_CHARS = 30_000
_MAX_SOURCE_REFS = 20
_MAX_TICKET_ID_CHARS = 200
_MAX_TICKET_URL_CHARS = 2_000
_MAX_INLINE_IMAGES = 10
_MAX_INLINE_IMAGE_BYTES = 5 * 1024 * 1024
_MAX_INLINE_IMAGE_BASE64_CHARS = ((_MAX_INLINE_IMAGE_BYTES + 2) // 3) * 4
_IMAGE_CONTENT_TYPES = frozenset({"image/avif", "image/gif", "image/jpeg", "image/png", "image/webp"})
_INLINE_IMAGE_KEY_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,79}")
_CID_IMAGE_SRC_RE = re.compile(
    r"(?P<prefix><img\b[^>]*?\ssrc\s*=\s*(?P<quote>[\"']))cid:(?P<key>[A-Za-z0-9][A-Za-z0-9_.-]{0,79})(?P=quote)",
    re.IGNORECASE,
)
_SENSITIVE_QUERY_KEYS = frozenset(
    {"access_token", "api_key", "authorization", "client_secret", "password", "secret", "token"}
)


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _data(row: Any) -> dict[str, Any]:
    value = getattr(row, "data", None)
    if isinstance(value, dict):
        return value
    if isinstance(row, dict):
        nested = row.get("data")
        return nested if isinstance(nested, dict) else row
    return {}


def _caller_org_id() -> str:
    org_id = str(getattr(context, "org_id", "") or "").strip()
    if not org_id:
        raise UserError("No organization is available for document authoring")
    return org_id


def _is_provider_or_platform() -> bool:
    return docs_access.caller_is_provider(context)


def _require_author_target(organization_id: str) -> str:
    target = str(organization_id or "").strip()
    if not target:
        raise UserError("organization_id is required")
    if not _is_provider_or_platform() and target != _caller_org_id():
        raise UserError("You can author only for your own organization")
    return target


def _safe_text(value: str, name: str, maximum: int) -> str:
    text = str(value or "").strip()
    if not text:
        raise UserError(f"{name} is required")
    if len(text) > maximum:
        raise UserError(f"{name} must be at most {maximum} characters")
    if contains_secret_like_text(text):
        raise UserError(f"{name} contains secret-like material and cannot be stored")
    return text


def _normalize_source_refs(source_refs: list[Mapping[str, Any]] | None) -> list[dict[str, str]]:
    if source_refs is None:
        return []
    if not isinstance(source_refs, list) or len(source_refs) > _MAX_SOURCE_REFS:
        raise UserError(f"source_refs must contain at most {_MAX_SOURCE_REFS} ticket references")
    normalized: list[dict[str, str]] = []
    for item in source_refs:
        if not isinstance(item, Mapping):
            raise UserError("Each source_refs entry must be ticket URL/ID metadata")
        ticket_id = _safe_text(str(item.get("ticket_id") or ""), "ticket_id", _MAX_TICKET_ID_CHARS)
        ticket_url = _safe_text(str(item.get("ticket_url") or ""), "ticket_url", _MAX_TICKET_URL_CHARS)
        parsed = urlparse(ticket_url)
        if parsed.scheme not in {"http", "https"} or not parsed.netloc or parsed.username or parsed.password:
            raise UserError("ticket_url must be an absolute HTTP(S) URL without credentials")
        if any(key.casefold() in _SENSITIVE_QUERY_KEYS for key in parse_qs(parsed.query)):
            raise UserError("ticket_url must not include secret-like query parameters")
        normalized.append({"ticket_id": ticket_id, "ticket_url": ticket_url})
    return normalized


def _validate_document_input(
    title: str, content: str, source_refs: list[Mapping[str, Any]] | None
) -> tuple[str, str, list[dict[str, str]]]:
    return (
        _safe_text(title, "title", _MAX_TITLE_CHARS),
        _safe_text(content, "content", _MAX_CONTENT_CHARS),
        _normalize_source_refs(source_refs),
    )


def _prepare_inline_images(
    content: str, inline_images: list[Mapping[str, Any]] | None
) -> tuple[str, list[dict[str, Any]]]:
    """Validate and resolve agent-supplied ``cid:<key>`` image placeholders."""
    matches = list(_CID_IMAGE_SRC_RE.finditer(content))
    placeholder_keys = {match.group("key") for match in matches}
    if not inline_images:
        if placeholder_keys:
            raise UserError("Each cid:<key> image placeholder requires a matching inline_images entry")
        return content, []
    if not isinstance(inline_images, list) or len(inline_images) > _MAX_INLINE_IMAGES:
        raise UserError(f"inline_images must contain at most {_MAX_INLINE_IMAGES} images")

    by_key: dict[str, dict[str, Any]] = {}
    for item in inline_images:
        if not isinstance(item, Mapping):
            raise UserError("Each inline_images entry must be image metadata and base64 content")
        key = str(item.get("key") or "").strip()
        if not _INLINE_IMAGE_KEY_RE.fullmatch(key):
            raise UserError("Each inline image key must use letters, numbers, dots, hyphens, or underscores")
        if key in by_key:
            raise UserError("inline_images keys must be unique")
        file_name = str(item.get("file_name") or "").strip()
        if not file_name or safe_file_name(file_name) != file_name:
            raise UserError("inline image file_name must already be a safe filename")
        content_type = str(item.get("content_type") or "").strip().casefold()
        if content_type not in _IMAGE_CONTENT_TYPES:
            raise UserError("inline image content_type must be PNG, JPEG, GIF, WebP, or AVIF")
        encoded = item.get("content_base64")
        if not isinstance(encoded, str) or not encoded:
            raise UserError("inline image content_base64 is required")
        if len(encoded) > _MAX_INLINE_IMAGE_BASE64_CHARS:
            raise UserError("inline images must be non-empty and no larger than 5 MB")
        try:
            content_bytes = base64.b64decode(encoded, validate=True)
        except (binascii.Error, ValueError):
            raise UserError("inline image content_base64 must be valid base64") from None
        if not content_bytes or len(content_bytes) > _MAX_INLINE_IMAGE_BYTES:
            raise UserError("inline images must be non-empty and no larger than 5 MB")
        by_key[key] = {
            "file_name": file_name,
            "content_type": content_type,
            "content": content_bytes,
        }

    if placeholder_keys != set(by_key):
        raise UserError("inline_images keys must exactly match cid:<key> image placeholders in content")
    if not matches:
        raise UserError("inline_images requires cid:<key> image placeholders in content")

    for image in by_key.values():
        image["attachment_id"] = str(uuid.uuid4())

    def replace(match: re.Match[str]) -> str:
        image = by_key[match.group("key")]
        return f'{match.group("prefix")}bifrost-attachment:{image["attachment_id"]}{match.group("quote")}'

    return _CID_IMAGE_SRC_RE.sub(replace, content), list(by_key.values())


async def _store_inline_images(
    organization_id: str, document_id: str, images: list[dict[str, Any]], restricted: bool
) -> list[str]:
    """Store native images then register them through the existing attachment guard."""
    if not images:
        return []
    await docs_ensure_file_grant(organization_id)
    location = "docs-restricted-attachments" if restricted else "docs-attachments"
    attachment_ids: list[str] = []
    unregistered_path = None
    try:
        for image in images:
            attachment_id = str(image["attachment_id"])
            path = f'{organization_id}/bifrost/documents/{document_id}/{attachment_id}/{image["file_name"]}'
            content = image["content"]
            await files.write_bytes(path, content, location=location, scope=organization_id, create_only=True)
            unregistered_path = path
            registration = await docs_register_attachment(
                parent_document_id=document_id,
                storage_path=path,
                file_name=str(image["file_name"]),
                content_type=str(image["content_type"]),
                size_bytes=len(content),
            )
            if str(registration.get("attachment_id") or "") != attachment_id:
                raise UserError("Inline image registration did not confirm the expected attachment")
            attachment_ids.append(attachment_id)
            unregistered_path = None
    except Exception:
        await _delete_registered_inline_images(attachment_ids)
        if unregistered_path:
            try:
                await files.delete(unregistered_path, location=location, scope=organization_id)
            except Exception:
                pass
        raise
    return attachment_ids


async def _delete_registered_inline_images(attachment_ids: list[str]) -> None:
    """Best-effort metadata/file rollback through the shared deletion guard."""
    for attachment_id in reversed(attachment_ids):
        try:
            await docs_delete_attachment(attachment_id)
        except Exception:
            pass


async def _get_native_draft(document_id: str) -> tuple[str, dict[str, Any]]:
    doc_id = str(document_id or "").strip()
    if not doc_id:
        raise UserError("document_id is required")
    row = await tables.get(DOCUMENTS_TABLE, doc_id)
    if row is None:
        raise UserError("Document not found")
    data = _data(row)
    if str(data.get("source_system") or "").casefold() != SOURCE_SYSTEM:
        raise UserError("Only Bifrost-authored documents can be changed by native authoring tools")
    if str(data.get("status") or "").casefold() != "draft":
        raise UserError("Only draft documents can be updated or published")
    org_id = str(data.get("organization_id") or "").strip()
    if not org_id:
        raise UserError("Document is missing its organization")
    _require_author_target(org_id)
    await docs_access.require_type(org_id, "documents")
    await require_editor("Changing a draft")
    await require_unrestricted_or_admin(data, "This draft")
    return doc_id, data


async def _validate_document_folder(organization_id: str, folder_id: str | None) -> tuple[str | None, bool]:
    """Return a folder ID and its restriction state after a scoped tenant check."""
    normalized = str(folder_id or "").strip()
    if not normalized:
        return None, False
    row = await tables.get(FOLDERS_TABLE, normalized, scope=organization_id)
    if row is None:
        raise UserError("Document folder not found")
    if str(_data(row).get("organization_id") or "") != organization_id:
        raise UserError("Document folder belongs to another organization")
    return normalized, not docs_access.is_unrestricted(_data(row))


async def _write_audit(
    organization_id: str, event_type: str, document_id: str, *, metadata: dict[str, Any] | None = None
) -> None:
    await tables.insert(
        AUDIT_TABLE,
        {
            "organization_id": organization_id,
            "event_type": event_type,
            "entity_type": "document",
            "entity_id": document_id,
            "summary": event_type.replace(".", " "),
            "actor": str(getattr(context, "user_id", None) or "workflow"),
            "actor_name": str(getattr(context, "name", None) or getattr(context, "email", None) or "") or None,
            "occurred_at": _now(),
            "metadata": metadata or {},
        },
    )


@tool(
    name="docs_create_draft",
    description="Create a bounded, tenant-scoped Bifrost Docs draft with safe ticket citations and inline screenshots.",
)
async def docs_create_draft(
    organization_id: str,
    title: str,
    content: str,
    source_refs: list[dict[str, str]] | None = None,
    folder_id: str | None = None,
    inline_images: list[dict[str, str]] | None = None,
    metadata: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Create a native organization-scoped draft; it is never globally visible.

    ``inline_images`` accepts ``key``, ``file_name``, ``content_type``, and
    ``content_base64`` entries. Each key must appear in ``content`` exactly as
    an image ``src=\"cid:<key>\"`` placeholder, which is replaced in place by a
    managed ``bifrost-attachment:`` reference.
    """
    target_org = _require_author_target(organization_id)
    await docs_access.require_type(target_org, "documents")
    await require_editor("Creating a draft")
    safe_title, supplied_content, safe_refs = _validate_document_input(title, content, source_refs)
    metadata_changes = normalize_metadata(metadata)
    safe_folder_id, folder_restricted = await _validate_document_folder(target_org, folder_id)
    if folder_restricted and not await caller_is_docs_admin():
        raise UserError("Creating a document in a restricted folder requires Bifrost Docs Administrator access")
    document_id = str(uuid.uuid4())
    await validate_document_references(target_org, supplied_content)
    safe_content, prepared_images = _prepare_inline_images(supplied_content, inline_images)
    # Attachment references add a bounded amount of text, but validate the
    # resolved value before it becomes durable content.
    safe_content = _safe_text(safe_content, "content", _MAX_CONTENT_CHARS)
    now = _now()
    await tables.insert(
        DOCUMENTS_TABLE,
        {
            "organization_id": target_org,
            "source_system": SOURCE_SYSTEM,
            "source_id": document_id,
            "source_url": safe_refs[0]["ticket_url"] if safe_refs else None,
            "source_updated_at": now,
            "name": safe_title,
            # The shared attachment registrar needs its parent row. This value
            # is resolved before success or the newly created row is removed.
            "content": supplied_content,
            "status": "draft",
            "visibility": "organization",
            "source_refs": safe_refs,
            "folder_id": safe_folder_id,
            "archived": False,
            "restricted": folder_restricted,
            **metadata_changes,
        },
        id=document_id,
        scope=target_org,
    )
    attachment_ids: list[str] = []
    try:
        attachment_ids = await _store_inline_images(target_org, document_id, prepared_images, folder_restricted)
        if prepared_images:
            await tables.update(
                DOCUMENTS_TABLE,
                document_id,
                {"content": safe_content, "source_updated_at": _now()},
                scope=target_org,
            )
    except Exception:
        await _delete_registered_inline_images(attachment_ids)
        try:
            await tables.delete_document(DOCUMENTS_TABLE, document_id, scope=target_org)
        except Exception:
            pass
        raise
    await _write_audit(target_org, "document.draft_created", document_id)
    result: dict[str, Any] = {
        "document_id": document_id,
        "organization_id": target_org,
        "status": "draft",
        "restricted": bool(folder_restricted),
    }
    if attachment_ids:
        result["inline_image_attachment_ids"] = attachment_ids
    return result


@tool(
    name="docs_update_draft",
    description="Update a bounded Bifrost Docs native draft and attach inline screenshots before provider Docs Admin publication.",
)
async def docs_update_draft(
    document_id: str,
    title: str | None = None,
    content: str | None = None,
    source_refs: list[dict[str, str]] | None = None,
    folder_id: str | None = _FOLDER_UNSET,
    inline_images: list[dict[str, str]] | None = None,
    metadata: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Update only a native draft after validating tenant authority and safe content.

    Omitting ``folder_id`` or a metadata field leaves its current value
    unchanged; an explicit null/blank folder or blank metadata value clears it.
    """
    doc_id, existing = await _get_native_draft(document_id)
    org_id = str(existing["organization_id"])
    changes: dict[str, Any] = {"source_updated_at": _now()}
    metadata_changes = normalize_metadata(metadata)
    if title is not None or content is not None or source_refs is not None or inline_images is not None:
        safe_title, safe_content, safe_refs = _validate_document_input(
            title if title is not None else str(existing.get("name") or ""),
            content if content is not None else str(existing.get("content") or ""),
            source_refs if source_refs is not None else existing.get("source_refs"),
        )
        safe_content, prepared_images = _prepare_inline_images(safe_content, inline_images)
        safe_content = _safe_text(safe_content, "content", _MAX_CONTENT_CHARS)
        if title is not None:
            changes["name"] = safe_title
        if content is not None or inline_images is not None:
            await validate_document_references(org_id, safe_content, existing.get("content") or "", doc_id)
            changes["content"] = safe_content
        if source_refs is not None:
            changes.update(source_url=safe_refs[0]["ticket_url"] if safe_refs else None, source_refs=safe_refs)
    else:
        prepared_images = []
    if folder_id != _FOLDER_UNSET:
        safe_folder_id, folder_restricted = await _validate_document_folder(org_id, folder_id)
        current_folder_id = str(existing.get("folder_id") or "").strip() or None
        if folder_restricted and safe_folder_id != current_folder_id:
            raise UserError(
                "Moving an existing draft into a restricted folder requires a restriction promotion workflow"
            )
        changes["folder_id"] = safe_folder_id
    changes.update(metadata_changes)
    restricted = not docs_access.is_unrestricted(existing)
    attachment_ids: list[str] = []
    try:
        attachment_ids = await _store_inline_images(org_id, doc_id, prepared_images, restricted)
        if any(
            existing.get(key) != value
            for key, value in changes.items()
            if key in {"name", "content", "folder_id", *METADATA_FIELDS}
        ):
            await revisions.record("documents", doc_id, org_id, existing)
        await tables.update(
            DOCUMENTS_TABLE,
            doc_id,
            changes,
            scope=org_id,
        )
    except Exception:
        await _delete_registered_inline_images(attachment_ids)
        raise
    await _write_audit(org_id, "document.draft_updated", doc_id)
    result: dict[str, Any] = {"document_id": doc_id, "organization_id": org_id, "status": "draft"}
    if attachment_ids:
        result["inline_image_attachment_ids"] = attachment_ids
    return result


@tool(
    name="docs_publish_draft",
    description="Publish a confirmed native Bifrost Docs draft and index its safe organization-scoped content.",
)
async def docs_publish_draft(document_id: str, confirmed: bool = False) -> dict[str, str]:
    """Publish one native draft after explicit confirmation.

    Whoever may edit the draft may publish it: an Editor in the draft's
    organization (any organization for provider staff), and only an
    Administrator for a restricted draft. ``_get_native_draft`` enforces that.
    """
    if confirmed is not True:
        raise UserError("Publishing requires confirmed=true user confirmation")
    doc_id, existing = await _get_native_draft(document_id)
    org_id = str(existing["organization_id"])
    _validate_document_input(
        str(existing.get("name") or ""),
        str(existing.get("content") or ""),
        existing.get("source_refs"),
    )
    published_at = _now()
    await tables.update(
        DOCUMENTS_TABLE,
        doc_id,
        {"status": "published", "published_at": published_at, "source_updated_at": published_at},
        scope=org_id,
    )
    try:
        await sync_document_index(org_id, doc_id)
    except Exception as index_error:
        try:
            await tables.update(
                DOCUMENTS_TABLE,
                doc_id,
                {"status": "draft", "published_at": None, "source_updated_at": _now()},
                scope=org_id,
            )
        except Exception as compensation_error:
            raise UserError(
                "Publishing could not be indexed and requires Docs Admin recovery"
            ) from compensation_error
        await _write_audit(
            org_id,
            "document.publish_reverted",
            doc_id,
            metadata={"reason": "knowledge_index_failed"},
        )
        raise UserError(
            "Publication was reverted to draft because knowledge indexing failed"
        ) from index_error
    await _write_audit(org_id, "document.published", doc_id)
    return {"document_id": doc_id, "organization_id": org_id, "status": "published"}


@tool(
    name="docs_archive_native",
    description="Archive a native Bifrost Docs document and remove its knowledge entry.",
)
async def docs_archive_native(document_id: str) -> dict[str, str]:
    """Archive a native document without deleting its audit trail or source citations."""
    doc_id = str(document_id or "").strip()
    if not doc_id:
        raise UserError("document_id is required")
    row = await tables.get(DOCUMENTS_TABLE, doc_id)
    if row is None:
        raise UserError("Document not found")
    existing = _data(row)
    if str(existing.get("source_system") or "").casefold() != SOURCE_SYSTEM:
        raise UserError("Only Bifrost-authored documents can be archived by native authoring tools")
    org_id = _require_author_target(str(existing.get("organization_id") or ""))
    await docs_access.require_type(org_id, "documents")
    await require_editor("Archiving a document")
    await require_unrestricted_or_admin(existing, "This document")
    await tables.update(
        DOCUMENTS_TABLE,
        doc_id,
        {"status": "archived", "archived": True, "source_updated_at": _now()},
        scope=org_id,
    )
    try:
        await sync_document_index(org_id, doc_id)
    except Exception as index_error:
        # Keep the archival state: search revalidates the source row before
        # returning a knowledge hit, so reverting would be less safe than
        # leaving the row inaccessible while cleanup is retried.
        await _write_audit(
            org_id,
            "document.archived_index_pending",
            doc_id,
            metadata={"reason": "knowledge_cleanup_failed"},
        )
        raise UserError("Document is archived, but knowledge cleanup is pending") from index_error
    await _write_audit(org_id, "document.archived", doc_id)
    return {"document_id": doc_id, "organization_id": org_id, "status": "archived"}
