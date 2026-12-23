"""Which IT Glue organizations import into which Bifrost organization.

An IT Glue Integration mapping pairs one Bifrost organization with one IT Glue
organization, and other tools rely on that pair. When a customer absorbs
another, both IT Glue organizations belong in one place. ``docs-source-merges``
records that: a merged source imports into the named organization, next to that
organization's own mapped source. It no longer imports through its own mapping,
which stays as it is.

The merge table wins over the mapping, so an IT Glue organization always has
at most one destination.
"""

from __future__ import annotations

from collections.abc import Iterable
from typing import Any

from bifrost import UserError

MERGES_TABLE = "docs-source-merges"
_PAGE = 500


async def load_merges(tables: Any) -> dict[str, dict[str, Any]]:
    """Merged IT Glue organization ID to its merge row."""
    merges: dict[str, dict[str, Any]] = {}
    offset = 0
    while True:
        page = await tables.query(MERGES_TABLE, where={}, limit=_PAGE, offset=offset)
        rows = list(page.documents or [])
        for row in rows:
            data = dict(row.data or {})
            source_id = str(data.get("source_organization_id") or "")
            target_id = str(data.get("organization_id") or "")
            if not source_id or not target_id or str(row.id) != source_id:
                raise UserError("An IT Glue source merge is invalid; remove it and add it again")
            merges[source_id] = data
        if len(rows) < _PAGE:
            return merges
        offset += len(rows)


def current_sources(mappings: Iterable[Any], merges: dict[str, dict[str, Any]]) -> dict[str, list[str]]:
    """Bifrost organization to the IT Glue organizations that import into it.

    An organization's own mapped source comes first. An organization with two
    mappings is ambiguous and left out.
    """
    sources: dict[str, list[str]] = {}
    for mapping in mappings:
        target_id = str(getattr(mapping, "organization_id", "") or "")
        source_id = str(getattr(mapping, "entity_id", "") or "")
        if target_id and source_id and source_id not in merges:
            sources.setdefault(target_id, []).append(source_id)
    sources = {target_id: source_ids for target_id, source_ids in sources.items() if len(source_ids) == 1}
    for source_id, merge in sorted(merges.items()):
        target_id = str(merge["organization_id"])
        # A merge adds to an organization that is itself mapped. Without that
        # mapping there is no connection to read the source through.
        if target_id in sources:
            sources[target_id].append(source_id)
    return sources


async def is_current_source(tables: Any, mapped_source_id: Any, target_id: str, source_id: str) -> bool:
    """Whether a source still imports into this organization, given the organization's own mapped source."""
    mapped = str(mapped_source_id or "")
    merges = await load_merges(tables)
    if not mapped or mapped in merges:
        return False
    merge = merges.get(source_id)
    return source_id == mapped if merge is None else str(merge["organization_id"]) == target_id
