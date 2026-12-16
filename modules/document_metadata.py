"""Validation for optional document ownership and review metadata."""

from __future__ import annotations

import re
from datetime import date
from typing import Any, Mapping

from bifrost import UserError


# Exported for migration and other document writers that need to preserve the
# same optional fields without accepting lifecycle changes.
METADATA_FIELDS = (
    "version_label",
    "owner",
    "last_reviewed_at",
    "next_review_at",
)

_DATE_FIELDS = frozenset({"last_reviewed_at", "next_review_at"})
_MAX_LENGTHS = {"version_label": 120, "owner": 240}
_ISO_DATE = re.compile(r"\d{4}-\d{2}-\d{2}\Z")


def normalize(metadata: Mapping[str, Any] | None) -> dict[str, str | None]:
    """Validate supplied metadata fields and normalize blank strings to clears.

    An absent field is intentionally not represented in the result, so callers
    can merge a partial update without overwriting existing metadata.
    """
    if metadata is None:
        return {}
    if not isinstance(metadata, Mapping):
        raise UserError("metadata must be an object")
    unknown = sorted(str(field) for field in metadata if not isinstance(field, str) or field not in METADATA_FIELDS)
    if unknown:
        raise UserError(f"These metadata fields cannot be changed: {', '.join(unknown)}")

    normalized: dict[str, str | None] = {}
    for field, value in metadata.items():
        if not isinstance(value, str):
            raise UserError(f"metadata.{field} must be text")
        text = value.strip()
        if not text:
            normalized[field] = None
            continue
        if field in _DATE_FIELDS:
            if not _ISO_DATE.fullmatch(text):
                raise UserError(f"metadata.{field} must use YYYY-MM-DD")
            try:
                date.fromisoformat(text)
            except ValueError:
                raise UserError(f"metadata.{field} must use YYYY-MM-DD") from None
        elif len(text) > _MAX_LENGTHS[field]:
            raise UserError(f"metadata.{field} must be at most {_MAX_LENGTHS[field]} characters")
        normalized[field] = text
    return normalized
