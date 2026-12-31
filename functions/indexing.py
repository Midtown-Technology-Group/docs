"""Admin repair and tenant-safe agent search for Bifrost Docs knowledge.

Stable knowledge keys are ``bifrost-docs:documents:{organization_id}:{document_id}``.
The ``document_id`` is the stable ``docs-documents`` destination row ID, so the
migration path can call ``sync_document_index`` after every upsert and
``delete_document_index`` before/after a document delete without consulting
mutable source names.

Indexed content is clean text with screenshot descriptions inlined (see
``modules/image_descriptions.py``).  Inline syncs describe only a few new images;
``docs_describe_pending_images`` runs on a schedule to finish the rest.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any

from bifrost import UserError, context, knowledge, organizations, tool, workflow

from modules.record_tables import tables
from modules import docs_access, file_hold
from modules.image_descriptions import (
    ImageBudget,
    ImageDescriptionOutcome,
    describe_document_images,
)
from modules.indexing_core import DOCUMENT_NAMESPACE, document_key, project_document


DOCUMENTS_TABLE = "docs-documents"
PENDING_TABLE = "docs-index-pending"
_MAX_SYNC_PAGE_SIZE = 100
# Image loads shared by one admin repair page and by one scheduled pickup run.
REPAIR_IMAGE_BUDGET = 25
PICKUP_IMAGE_BUDGET = 40
_MAX_PICKUP_IMAGE_BUDGET = 200
_PICKUP_DOCUMENTS_PER_ORG = 25
# A document whose images keep failing to describe is dropped from the queue
# after this many failed pickups; it stays indexed with placeholders.
MAX_PICKUP_ATTEMPTS = 5
_MAX_SEARCH_RESULTS = 10
_MAX_EXCERPT_CHARS = 1_000


def _data(row: Any) -> dict[str, Any]:
    value = getattr(row, "data", None)
    if isinstance(value, dict):
        return value
    if isinstance(row, dict):
        nested = row.get("data")
        return nested if isinstance(nested, dict) else row
    return {}


def _required_identifier(value: str | None, name: str) -> str:
    normalized = str(value or "").strip()
    if not normalized:
        raise UserError(f"{name} is required")
    return normalized


def _caller_org_id() -> str | None:
    value = getattr(context, "org_id", None)
    return str(value) if value else None


def _caller_may_cross_org() -> bool:
    return docs_access.caller_is_provider(context)


def _resolve_caller_org(organization_id: str | None) -> str:
    """Resolve a requested tenant without widening a customer caller's scope."""
    caller_org = _caller_org_id()
    requested = str(organization_id or caller_org or "").strip()
    if not requested:
        raise UserError("organization_id is required for provider-wide searches")
    if not _caller_may_cross_org():
        if not caller_org:
            raise UserError("No organization is available for this search")
        if requested != caller_org:
            raise UserError("You can search only your own organization")
    return requested


async def delete_document_index(organization_id: str, document_id: str) -> None:
    """Delete one document's deterministic, organization-scoped index entry."""
    org_id = _required_identifier(organization_id, "organization_id")
    doc_id = _required_identifier(document_id, "document_id")
    await knowledge.delete(
        document_key(org_id, doc_id),
        namespace=DOCUMENT_NAMESPACE,
        scope=org_id,
    )


@dataclass(frozen=True)
class IndexSyncResult:
    """What one document sync did; existing callers may ignore it."""

    indexed: bool
    reason: str | None = None
    image_refs: int = 0
    described: int = 0
    pending_images: int = 0
    failed_images: int = 0


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


async def _record_pending(org_id: str, doc_id: str, pending_images: int) -> None:
    """Queue a document whose images still need descriptions; never fails the sync."""
    try:
        await tables.upsert(
            PENDING_TABLE,
            doc_id,
            {
                "organization_id": org_id,
                "document_id": doc_id,
                "pending_images": pending_images,
                "attempts": 0,
                "queued_at": _now(),
            },
            scope=org_id,
        )
    except Exception:
        pass


async def sync_document_index(
    organization_id: str,
    document_id: str,
    *,
    image_budget: ImageBudget | None = None,
    record_pending: bool = True,
) -> IndexSyncResult:
    """Upsert a safe projection, or remove the stale entry if it is ineligible.

    This is intentionally the migration integration point: call it after a
    ``docs-documents`` upsert.  The function never indexes a row outside the
    supplied Bifrost organization and removes a previously valid entry when the
    row becomes restricted, archived, secret-shaped, or disappears.

    Eligible documents are indexed as clean text.  Inline images are replaced
    by cached vision descriptions; at most ``image_budget`` new images are
    described (a small inline default keeps edits fast).  Images still owed a
    description are queued in ``docs-index-pending`` for the scheduled pickup.
    An image showing a credential removes the whole document from the index.
    Image problems never raise.
    """
    org_id = _required_identifier(organization_id, "organization_id")
    doc_id = _required_identifier(document_id, "document_id")
    row = await tables.get(DOCUMENTS_TABLE, doc_id, scope=org_id)
    data = _data(row)
    decision = project_document(data, organization_id=org_id, document_id=doc_id)
    if decision.entry is None:
        await delete_document_index(org_id, doc_id)
        return IndexSyncResult(indexed=False, reason=decision.reason)

    budget = image_budget if image_budget is not None else ImageBudget.inline()
    try:
        images = await describe_document_images(data, org_id, budget)
    except Exception:
        # Defensive: an unexpected image-path error indexes placeholders and
        # leaves the document for a later attempt instead of failing the edit.
        images = ImageDescriptionOutcome(image_refs=1, pending=1, failed=1)
    if images.credential_flagged:
        await delete_document_index(org_id, doc_id)
        return IndexSyncResult(
            indexed=False,
            reason="image_credential",
            image_refs=images.image_refs,
            described=images.described,
        )
    if images.descriptions:
        decision = project_document(
            data,
            organization_id=org_id,
            document_id=doc_id,
            image_descriptions=images.descriptions,
        )
        if decision.entry is None:
            await delete_document_index(org_id, doc_id)
            return IndexSyncResult(indexed=False, reason=decision.reason, image_refs=images.image_refs)
    await knowledge.store(
        decision.entry.content,
        namespace=decision.entry.namespace,
        key=decision.entry.key,
        metadata=decision.entry.metadata,
        scope=org_id,
    )
    if images.pending and record_pending:
        await _record_pending(org_id, doc_id, images.pending)
    return IndexSyncResult(
        indexed=True,
        image_refs=images.image_refs,
        described=images.described,
        pending_images=images.pending,
        failed_images=images.failed,
    )


@workflow(
    name="docs_sync_knowledge_index",
    description="Repair a bounded page of safe Bifrost Docs document knowledge for one organization.",
    category="Bifrost Docs Administration",
)
async def docs_sync_knowledge_index(
    organization_id: str,
    limit: int = _MAX_SYNC_PAGE_SIZE,
    offset: int = 0,
) -> dict[str, Any]:
    """Admin-only repair workflow; sync in bounded pages rather than broad writes."""
    org_id = _resolve_caller_org(organization_id)
    if limit < 1 or limit > _MAX_SYNC_PAGE_SIZE:
        raise UserError(f"limit must be between 1 and {_MAX_SYNC_PAGE_SIZE}")
    if offset < 0:
        raise UserError("offset must be zero or greater")

    page = await tables.query(
        DOCUMENTS_TABLE,
        where={"organization_id": org_id},
        order_by="created_at",
        order_dir="asc",
        limit=limit,
        offset=offset,
        scope=org_id,
    )
    indexed = 0
    removed = 0
    described = 0
    pending_images = 0
    budget = ImageBudget.background(REPAIR_IMAGE_BUDGET)
    for row in page.documents:
        doc_id = str(getattr(row, "id", "") or "")
        result = await sync_document_index(org_id, doc_id, image_budget=budget)
        described += result.described
        pending_images += result.pending_images
        if result.indexed:
            indexed += 1
        else:
            removed += 1

    returned = len(page.documents)
    return {
        "organization_id": org_id,
        "indexed": indexed,
        "removed": removed,
        "processed": returned,
        "images_described": described,
        "images_pending": pending_images,
        "next_offset": offset + returned if returned == limit else None,
    }


def _organization_id(organization: Any) -> str:
    value = getattr(organization, "id", None)
    if value is None and isinstance(organization, dict):
        value = organization.get("id")
    return str(value or "").strip()


def _organization_active(organization: Any) -> bool:
    value = getattr(organization, "is_active", None)
    if value is None and isinstance(organization, dict):
        value = organization.get("is_active")
    return value is not False


async def _pickup_organizations(organization_id: str | None) -> list[str]:
    if organization_id:
        return [_resolve_caller_org(organization_id)]
    if not _caller_may_cross_org():
        caller_org = _caller_org_id()
        if not caller_org:
            raise UserError("No organization is available for image description pickup")
        return [caller_org]
    org_ids = sorted(
        {
            org_id
            for organization in await organizations.list() or []
            if _organization_active(organization) and (org_id := _organization_id(organization))
        }
    )
    return org_ids


async def _finish_pending(org_id: str, row: Any, result: IndexSyncResult | None) -> str:
    """Clear, retain, or give up on one queue row after its pickup sync."""
    doc_id = str(getattr(row, "id", "") or "")
    data = _data(row)
    if result is not None and result.pending_images == 0:
        await tables.delete_document(PENDING_TABLE, doc_id, scope=org_id)
        return "completed"
    failed = result is None or result.failed_images > 0
    attempts = int(data.get("attempts") or 0) + (1 if failed else 0)
    if attempts >= MAX_PICKUP_ATTEMPTS:
        await tables.delete_document(PENDING_TABLE, doc_id, scope=org_id)
        return "abandoned"
    await tables.update(
        PENDING_TABLE,
        doc_id,
        {
            "pending_images": result.pending_images if result is not None else data.get("pending_images"),
            "attempts": attempts,
            "last_attempt_at": _now(),
        },
        scope=org_id,
    )
    return "pending"


@workflow(
    name="docs_describe_pending_images",
    description="Describe queued Bifrost Docs screenshots within a bounded budget and re-index their documents.",
    category="Bifrost Docs Administration",
)
async def docs_describe_pending_images(
    organization_id: str | None = None,
    image_budget: int = PICKUP_IMAGE_BUDGET,
) -> dict[str, Any]:
    """Scheduled pickup for documents whose inline sync left images undescribed.

    Without ``organization_id`` a provider or platform caller (the schedule)
    walks every active organization's queue.  Work stops when the shared image
    budget or deadline is reached; remaining rows wait for the next run.
    """
    if image_budget < 1 or image_budget > _MAX_PICKUP_IMAGE_BUDGET:
        raise UserError(f"image_budget must be between 1 and {_MAX_PICKUP_IMAGE_BUDGET}")
    org_ids = await _pickup_organizations(organization_id)
    if file_hold.image_descriptions_held():
        # The queue is kept intact for after release; nothing is read, described or re-indexed.
        return {"organizations": len(org_ids), "documents": 0, "completed": 0, "pending": 0, "abandoned": 0,
                "images_described": 0, "errors": 0, "budget_exhausted": False, "held": True}
    budget = ImageBudget.background(image_budget)
    counts = {"documents": 0, "completed": 0, "pending": 0, "abandoned": 0, "images_described": 0, "errors": 0}
    for org_id in org_ids:
        if budget.exhausted:
            break
        try:
            page = await tables.query(
                PENDING_TABLE,
                where={"organization_id": org_id},
                order_by="queued_at",
                order_dir="asc",
                limit=_PICKUP_DOCUMENTS_PER_ORG,
                scope=org_id,
                skip_count=True,
            )
        except Exception:
            counts["errors"] += 1
            continue
        for row in page.documents:
            if budget.exhausted:
                break
            doc_id = str(getattr(row, "id", "") or "")
            if not doc_id:
                continue
            counts["documents"] += 1
            try:
                result: IndexSyncResult | None = await sync_document_index(
                    org_id, doc_id, image_budget=budget, record_pending=False
                )
            except Exception:
                counts["errors"] += 1
                result = None
            if result is not None:
                counts["images_described"] += result.described
            try:
                counts[await _finish_pending(org_id, row, result)] += 1
            except Exception:
                counts["errors"] += 1
    return {
        "organizations": len(org_ids),
        **counts,
        "budget_exhausted": budget.exhausted,
    }


@tool(
    name="docs_search_knowledge",
    description=(
        "Search safe, non-restricted Bifrost Docs document excerpts for one authorized "
        "organization and return source citations."
    ),
)
async def docs_search_knowledge(
    query: str,
    organization_id: str | None = None,
    limit: int = 5,
) -> dict[str, Any]:
    """Tenant-safe agent read tool over the explicitly indexed document subset."""
    text = (query or "").strip()
    if len(text) < 2:
        raise UserError("Search query must contain at least two characters")
    if len(text) > 1_000:
        raise UserError("Search query must be at most 1000 characters")
    if limit < 1 or limit > _MAX_SEARCH_RESULTS:
        raise UserError(f"limit must be between 1 and {_MAX_SEARCH_RESULTS}")

    org_id = _resolve_caller_org(organization_id)
    await docs_access.require_type(org_id, "documents")
    matches = await knowledge.search(
        text,
        namespace=DOCUMENT_NAMESPACE,
        limit=limit,
        scope=org_id,
        fallback=False,
    )
    results: list[dict[str, Any]] = []
    for item in matches:
        metadata = getattr(item, "metadata", None)
        if not isinstance(metadata, dict):
            continue
        # Defense in depth for stale/manual knowledge rows: only this module's
        # typed, organization-matching projection may be returned to the agent.
        if (
            metadata.get("product") != "bifrost-docs"
            or metadata.get("resource_type") != "document"
            or metadata.get("organization_id") != org_id
        ):
            continue
        document_id = str(metadata.get("document_id") or "")
        if not document_id:
            continue
        try:
            source_row = await tables.get(DOCUMENTS_TABLE, document_id, scope=org_id)
        except Exception:
            continue
        current = project_document(
            _data(source_row), organization_id=org_id, document_id=document_id
        )
        if (
            current.entry is None
            or current.entry.key != document_key(org_id, document_id)
            or current.entry.metadata.get("source_updated_at") != metadata.get("source_updated_at")
        ):
            continue
        results.append(
            {
                "document_id": metadata.get("document_id"),
                "title": metadata.get("title"),
                "citation": metadata.get("citation"),
                "source_system": metadata.get("source_system"),
                "source_id": metadata.get("source_id"),
                "source_updated_at": metadata.get("source_updated_at") or None,
                "score": getattr(item, "score", None),
                "excerpt": str(getattr(item, "content", ""))[:_MAX_EXCERPT_CHARS],
            }
        )
    return {
        "query": text,
        "organization_id": org_id,
        "results": results,
        "result_count": len(results),
        "citations_required": True,
        "secrets_included": False,
    }
