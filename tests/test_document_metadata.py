"""Document metadata validation shared by draft and ordinary document edits."""

from __future__ import annotations

import pytest

from modules import document_metadata


def test_metadata_normalizes_partial_values_and_blank_clears() -> None:
    assert document_metadata.normalize({
        "version_label": " 3.2 ",
        "owner": " Documentation team ",
        "last_reviewed_at": "2026-12-01",
        "next_review_at": "   ",
    }) == {
        "version_label": "3.2",
        "owner": "Documentation team",
        "last_reviewed_at": "2026-12-01",
        "next_review_at": None,
    }


@pytest.mark.parametrize("metadata, message", [
    ({"last_reviewed_at": "12/01/2026"}, "YYYY-MM-DD"),
    ({"version_label": 3.2}, "must be text"),
    ({"version_label": "v" * 121}, "at most 120"),
    ({"owner": "o" * 241}, "at most 240"),
    ({"status": "published"}, "cannot be changed"),
    ([], "must be an object"),
])
def test_metadata_rejects_invalid_values(metadata, message: str) -> None:
    with pytest.raises(document_metadata.UserError, match=message):
        document_metadata.normalize(metadata)
