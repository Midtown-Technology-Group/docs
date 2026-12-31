"""Vision-model descriptions of document images for knowledge indexing.

Screenshots in how-to documents carry most of their instructions (menu paths,
labels, setting values, error text).  This module replaces each eligible
``bifrost-attachment:`` image with a short text description so knowledge search
can find it.

Safety rules:

* Callers describe images only for documents that already passed the
  ``project_document`` eligibility checks, so restricted, archived and draft
  documents are never sent to a model.
* An image is eligible only when its metadata row belongs to the same
  organization, is unrestricted, not quarantined, has no integrity error, lives
  in an unrestricted managed-file location, has an allowed image type, and is
  within the size limit.  Bytes are checked against the stored SHA-256 and the
  declared image type before they are sent anywhere.
* Descriptions are cached per organization by image SHA-256.  A description
  that the model flags as showing a credential, or that looks secret-shaped, is
  never cached or indexed: only the flag is stored, and the caller removes the
  whole document from the index.
* Every failure becomes a placeholder.  Nothing here raises into an edit.
"""

from __future__ import annotations

import hashlib
import re
import time
from collections.abc import Mapping
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any

from bifrost import ai, files
from bifrost.models import AIInputFile
from pydantic import BaseModel, Field

from modules.record_tables import tables
from modules import file_hold
from modules.html_text import attachment_image_refs, safe_inline_text
from modules.indexing_core import contains_secret_like_text, document_source_html


ATTACHMENTS_TABLE = "docs-attachments"
DESCRIPTIONS_TABLE = "docs-image-descriptions"
# Bump to re-describe cached images after a prompt or model change.
DESCRIPTION_VERSION = "1"

# Image loads (byte reads, each usually followed by one vision call) allowed per
# call path.  Inline edits, authoring and migration stay fast; the scheduled
# pickup and the admin repair page work through the backlog.
INLINE_IMAGE_BUDGET = 2
INLINE_AI_TIMEOUT_SECONDS = 15.0
INLINE_DEADLINE_SECONDS = 25.0
BACKGROUND_AI_TIMEOUT_SECONDS = 60.0
BACKGROUND_DEADLINE_SECONDS = 1_200.0

# Anthropic-style vision limits are about 5 MB of base64, which is ~3.75 MB raw.
MAX_IMAGE_BYTES = 3_750_000
MAX_IMAGES_PER_DOCUMENT = 50
MAX_DESCRIPTION_CHARS = 1_500
_MAX_OUTPUT_TOKENS = 700

_CONTENT_TYPES = {
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/jpg": "jpg",
    "image/pjpeg": "jpg",
    "image/gif": "gif",
    "image/webp": "webp",
}
_SHA256 = re.compile(r"^[0-9a-f]{64}$")

_SYSTEM_PROMPT = (
    "You describe images from IT operations documentation so the steps they show can be "
    "found with text search. Report only what is visible. Never reproduce a password, API "
    "key, token, private key, recovery code, or MFA QR/seed value, even if one is visible."
)
_USER_PROMPT = (
    "Describe this documentation image. Start with one or two sentences naming the "
    "application and the screen, dialog, or diagram shown. Then transcribe the visible UI "
    "text that helps someone follow the steps: menu paths, tab, button and field labels, "
    "setting names and their values, and any error or status messages. Keep it under 1200 "
    "characters. Set contains_credential to true if the image shows any password, API key, "
    "token, client secret, private key, recovery code, or an MFA enrollment QR code or seed "
    "in readable form (masked dots do not count)."
)


class ScreenshotDescription(BaseModel):
    """Structured vision-model result."""

    description: str = Field(
        description=(
            "What the image shows plus a transcription of visible UI text (menu paths, labels, "
            "setting values, error messages). No secret values."
        )
    )
    contains_credential: bool = Field(
        description="True when a readable password, key, token, recovery code or MFA seed/QR is visible."
    )


class ImageBudget:
    """A shared allowance of image loads, with an optional wall-clock deadline."""

    def __init__(self, loads: int, *, deadline_seconds: float | None = None, ai_timeout: float) -> None:
        self.remaining = max(int(loads), 0)
        self.ai_timeout = ai_timeout
        self._deadline = time.monotonic() + deadline_seconds if deadline_seconds else None

    @classmethod
    def inline(cls) -> "ImageBudget":
        return cls(
            INLINE_IMAGE_BUDGET,
            deadline_seconds=INLINE_DEADLINE_SECONDS,
            ai_timeout=INLINE_AI_TIMEOUT_SECONDS,
        )

    @classmethod
    def background(cls, loads: int) -> "ImageBudget":
        return cls(
            loads,
            deadline_seconds=BACKGROUND_DEADLINE_SECONDS,
            ai_timeout=BACKGROUND_AI_TIMEOUT_SECONDS,
        )

    @property
    def exhausted(self) -> bool:
        return self.remaining <= 0 or (self._deadline is not None and time.monotonic() >= self._deadline)

    def take(self) -> bool:
        if self.exhausted:
            return False
        self.remaining -= 1
        return True


@dataclass
class ImageDescriptionOutcome:
    """Descriptions to inline, plus what is still owed for later pickup."""

    descriptions: dict[str, str] = field(default_factory=dict)
    credential_flagged: bool = False
    image_refs: int = 0
    pending: int = 0
    failed: int = 0
    described: int = 0


@dataclass(frozen=True)
class _Candidate:
    ref: str
    path: str
    location: str
    content_type: str
    sha256: str | None


def _data(row: Any) -> dict[str, Any]:
    value = getattr(row, "data", None)
    if isinstance(value, dict):
        return value
    if isinstance(row, dict):
        nested = row.get("data")
        return nested if isinstance(nested, dict) else row
    return {}


def _row_id(row: Any) -> str:
    value = getattr(row, "id", None)
    if value is None and isinstance(row, dict):
        value = row.get("id")
    return str(value or "")


def _truthy(value: Any) -> bool:
    return value is True or (isinstance(value, str) and value.strip().casefold() in {"true", "1", "yes"})


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def normalized_content_type(value: Any) -> str | None:
    text = str(value or "").split(";", 1)[0].strip().casefold()
    if text not in _CONTENT_TYPES:
        return None
    return "image/jpeg" if _CONTENT_TYPES[text] == "jpg" else text


def _matches_signature(data: bytes, content_type: str) -> bool:
    if content_type == "image/png":
        return data.startswith(b"\x89PNG\r\n\x1a\n")
    if content_type == "image/jpeg":
        return data.startswith(b"\xff\xd8\xff")
    if content_type == "image/gif":
        return data.startswith((b"GIF87a", b"GIF89a"))
    if content_type == "image/webp":
        return len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP"
    return False


def _safe_path(path: str, organization_id: str) -> bool:
    if not path.startswith(f"{organization_id}/") or "\\" in path:
        return False
    return all(part not in {"", ".", ".."} for part in path.split("/"))


def eligible_image(ref: str, data: Mapping[str, Any], organization_id: str) -> _Candidate | None:
    """Return a describable image candidate, or ``None`` for a permanent placeholder."""
    if str(data.get("organization_id") or "") != organization_id:
        return None
    if file_hold.image_descriptions_held():
        # No image is read for or sent to a model while descriptions are held (modules/file_hold).
        return None
    if _truthy(data.get("restricted")) or _truthy(data.get("quarantined")) or data.get("integrity_error"):
        return None
    if str(data.get("parent_type") or "") != "documents":
        return None
    content_type = normalized_content_type(data.get("content_type"))
    if content_type is None:
        return None
    size = data.get("size_bytes")
    if size is not None:
        try:
            if int(size) > MAX_IMAGE_BYTES or int(size) <= 0:
                return None
        except (TypeError, ValueError):
            return None
    location = str(data.get("storage_location") or "")
    file_kind = str(data.get("file_kind") or "")
    source_system = str(data.get("source_system") or "")
    if file_kind == "document_image":
        # Migrated inline images: registered, unrestricted content location.
        if location != "docs-content" or data.get("metadata_registered") is not True:
            return None
    elif file_kind == "attachment" and source_system == "bifrost":
        # Native editor uploads are registered as document attachments in the
        # unrestricted attachment location and carry no digest until described.
        if location != "docs-attachments":
            return None
    else:
        return None
    path = str(data.get("storage_path") or "").strip()
    if not _safe_path(path, organization_id):
        return None
    digest = str(data.get("sha256") or "").strip().casefold()
    if digest and not _SHA256.match(digest):
        return None
    if not digest and file_kind == "document_image":
        return None
    return _Candidate(ref=ref, path=path, location=location, content_type=content_type, sha256=digest or None)


async def _query_by_ids(table: str, ids: list[str], organization_id: str) -> dict[str, dict[str, Any]]:
    if not ids:
        return {}
    page = await tables.query(
        table,
        document_ids=ids,
        limit=len(ids),
        scope=organization_id,
        skip_count=True,
    )
    return {_row_id(row): _data(row) for row in getattr(page, "documents", None) or []}


def _cached_result(row: Mapping[str, Any] | None) -> tuple[str, str | None] | None:
    """Return ``("flagged", None)``, ``("described", text)`` or ``None`` for a miss."""
    if not row or str(row.get("description_version") or "") != DESCRIPTION_VERSION:
        return None
    if _truthy(row.get("contains_credential")):
        return ("flagged", None)
    text = safe_inline_text(str(row.get("description") or ""), MAX_DESCRIPTION_CHARS)
    if not text:
        return None
    if contains_secret_like_text(text):
        return ("flagged", None)
    return ("described", text)


async def _store_cache(organization_id: str, digest: str, description: str | None, flagged: bool) -> None:
    try:
        await tables.upsert(
            DESCRIPTIONS_TABLE,
            digest,
            {
                "organization_id": organization_id,
                "sha256": digest,
                "restricted": False,
                "contains_credential": flagged,
                # A flagged description is never stored; only the flag is.
                "description": None if flagged else description,
                "description_version": DESCRIPTION_VERSION,
                "described_at": _now(),
            },
            scope=organization_id,
        )
    except Exception:
        # The description is still used for this sync; a later sync re-describes.
        pass


async def _remember_native_digest(organization_id: str, ref: str, digest: str) -> None:
    try:
        await tables.update(ATTACHMENTS_TABLE, ref, {"sha256": digest}, scope=organization_id)
    except Exception:
        pass


async def _describe(candidate: _Candidate, data: bytes, organization_id: str, timeout: float) -> tuple[str, bool]:
    file_hold.require_descriptions_released()
    extension = _CONTENT_TYPES[candidate.content_type]
    result = await ai.complete(
        prompt=_USER_PROMPT,
        system=_SYSTEM_PROMPT,
        files=[AIInputFile(filename=f"screenshot.{extension}", content_type=candidate.content_type, data=data)],
        response_format=ScreenshotDescription,
        max_tokens=_MAX_OUTPUT_TOKENS,
        org_id=organization_id,
        timeout=timeout,
    )
    if isinstance(result, ScreenshotDescription):
        description, flagged = result.description, result.contains_credential
    else:
        description = str(getattr(result, "description", "") or "")
        flagged = bool(getattr(result, "contains_credential", False))
    text = safe_inline_text(description, MAX_DESCRIPTION_CHARS)
    return text, bool(flagged) or contains_secret_like_text(text) or contains_secret_like_text(description)


async def describe_document_images(
    document: Mapping[str, Any], organization_id: str, budget: ImageBudget
) -> ImageDescriptionOutcome:
    """Resolve descriptions for an eligible document's inline images.

    The caller must have confirmed the document is indexable.  This function
    never raises for an image problem: unreadable or undescribable images stay
    as placeholders and are counted as ``pending`` when a later attempt may
    succeed.
    """
    refs = attachment_image_refs(document_source_html(document))[:MAX_IMAGES_PER_DOCUMENT]
    outcome = ImageDescriptionOutcome(image_refs=len(refs))
    if not refs or file_hold.image_descriptions_held():
        # Held: placeholders only. No row, cache, byte or model read, and nothing is queued.
        return outcome
    try:
        rows = await _query_by_ids(ATTACHMENTS_TABLE, refs, organization_id)
    except Exception:
        outcome.pending = len(refs)
        outcome.failed = len(refs)
        return outcome
    candidates = [
        candidate
        for ref in refs
        if (candidate := eligible_image(ref, rows.get(ref) or {}, organization_id)) is not None
    ]
    if not candidates:
        return outcome
    known = sorted({candidate.sha256 for candidate in candidates if candidate.sha256})
    try:
        cache = await _query_by_ids(DESCRIPTIONS_TABLE, known, organization_id)
    except Exception:
        cache = {}

    for candidate in candidates:
        cached = _cached_result(cache.get(candidate.sha256)) if candidate.sha256 else None
        if cached is not None:
            if cached[0] == "flagged":
                outcome.credential_flagged = True
                return outcome
            outcome.descriptions[candidate.ref] = str(cached[1])
            continue
        if not budget.take():
            outcome.pending += 1
            continue
        try:
            data = await files.read_bytes(candidate.path, location=candidate.location, scope=organization_id)
        except Exception:
            outcome.failed += 1
            outcome.pending += 1
            continue
        if not isinstance(data, (bytes, bytearray)) or not data or len(data) > MAX_IMAGE_BYTES:
            continue
        data = bytes(data)
        if not _matches_signature(data, candidate.content_type):
            continue
        digest = hashlib.sha256(data).hexdigest()
        if candidate.sha256 and digest != candidate.sha256:
            # Stored bytes do not match their verified digest: never describe them.
            continue
        if candidate.sha256 is None:
            await _remember_native_digest(organization_id, candidate.ref, digest)
            try:
                cached_row = await tables.get(DESCRIPTIONS_TABLE, digest, scope=organization_id)
            except Exception:
                cached_row = None
            cached = _cached_result(_data(cached_row) if cached_row is not None else None)
            if cached is not None:
                if cached[0] == "flagged":
                    outcome.credential_flagged = True
                    return outcome
                outcome.descriptions[candidate.ref] = str(cached[1])
                continue
        try:
            description, flagged = await _describe(candidate, data, organization_id, budget.ai_timeout)
        except Exception:
            outcome.failed += 1
            outcome.pending += 1
            continue
        if flagged:
            await _store_cache(organization_id, digest, None, True)
            outcome.credential_flagged = True
            return outcome
        if not description:
            outcome.failed += 1
            outcome.pending += 1
            continue
        await _store_cache(organization_id, digest, description, False)
        cache[digest] = {"description": description, "description_version": DESCRIPTION_VERSION}
        outcome.descriptions[candidate.ref] = description
        outcome.described += 1
    return outcome
