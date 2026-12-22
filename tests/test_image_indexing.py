"""Screenshot descriptions in knowledge indexing, with fakes for AI, files and tables."""

from __future__ import annotations

import asyncio
import hashlib
from types import SimpleNamespace
from typing import Any

import pytest

from functions import indexing
from modules import image_descriptions
from modules.image_descriptions import DESCRIPTION_VERSION, ImageBudget, ScreenshotDescription
from modules.indexing_core import document_key

ORG = "org-a"
PNG = b"\x89PNG\r\n\x1a\n" + b"screenshot-bytes"
PNG_2 = b"\x89PNG\r\n\x1a\n" + b"another-screenshot"
PNG_3 = b"\x89PNG\r\n\x1a\n" + b"third-screenshot"


def _sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


class FakeTables:
    def __init__(self) -> None:
        self.rows: dict[tuple[str, str], dict[str, dict[str, Any]]] = {}
        self.writes: list[tuple[str, str, str, dict[str, Any]]] = []

    def put(self, table: str, doc_id: str, data: dict[str, Any], scope: str = ORG) -> None:
        self.rows.setdefault((table, scope), {})[doc_id] = dict(data)

    def table(self, table: str, scope: str = ORG) -> dict[str, dict[str, Any]]:
        return self.rows.get((table, scope), {})

    def _doc(self, doc_id: str, data: dict[str, Any]) -> SimpleNamespace:
        return SimpleNamespace(id=doc_id, data=dict(data))

    async def get(self, table: str, doc_id: str, scope: str | None = None, **_kwargs):
        data = self.table(table, scope or ORG).get(doc_id)
        return None if data is None else self._doc(doc_id, data)

    async def query(self, table: str, where=None, document_ids=None, limit=100, scope=None, **_kwargs):
        rows = self.table(table, scope or ORG)
        items = [
            self._doc(doc_id, data)
            for doc_id, data in rows.items()
            if (document_ids is None or doc_id in document_ids)
            and all(data.get(key) == value for key, value in (where or {}).items())
        ]
        return SimpleNamespace(documents=items[:limit])

    async def upsert(self, table: str, doc_id: str, data: dict[str, Any], scope: str | None = None, **_kwargs):
        self.writes.append(("upsert", table, doc_id, dict(data)))
        self.put(table, doc_id, data, scope or ORG)

    async def update(self, table: str, doc_id: str, data: dict[str, Any], scope: str | None = None, **_kwargs):
        self.writes.append(("update", table, doc_id, dict(data)))
        rows = self.table(table, scope or ORG)
        if doc_id in rows:
            rows[doc_id].update(data)

    async def delete_document(self, table: str, doc_id: str, scope: str | None = None, **_kwargs):
        self.writes.append(("delete", table, doc_id, {}))
        return self.table(table, scope or ORG).pop(doc_id, None) is not None


class FakeFiles:
    def __init__(self) -> None:
        self.blobs: dict[tuple[str, str], bytes] = {}
        self.reads: list[tuple[str, str, str]] = []
        self.fail: set[str] = set()

    async def read_bytes(self, path: str, location: str = "workspace", scope: str | None = None, **_kwargs) -> bytes:
        self.reads.append((path, location, str(scope)))
        if path in self.fail:
            raise RuntimeError("storage unavailable")
        return self.blobs[(location, path)]


class FakeAI:
    def __init__(self) -> None:
        self.calls: list[dict[str, Any]] = []
        self.results: dict[bytes, ScreenshotDescription] = {}
        self.fail = False

    async def complete(self, **kwargs):
        self.calls.append(kwargs)
        if self.fail:
            raise RuntimeError("model unavailable")
        data = kwargs["files"][0].data
        return self.results.get(
            data,
            ScreenshotDescription(
                description="Windows Settings > Network & Internet > VPN with an Add VPN button",
                contains_credential=False,
            ),
        )


class FakeKnowledge:
    def __init__(self) -> None:
        self.stored: list[dict[str, Any]] = []
        self.deleted: list[str] = []

    async def store(self, content: str, **kwargs):
        self.stored.append({"content": content, **kwargs})
        return "id"

    async def delete(self, key: str, **_kwargs):
        self.deleted.append(key)
        return True

    async def search(self, query: str, **_kwargs):
        return [
            SimpleNamespace(
                content=item["content"],
                score=0.9,
                metadata=item["metadata"],
            )
            for item in self.stored
        ]


@pytest.fixture
def env(monkeypatch):
    tables, files, ai, knowledge = FakeTables(), FakeFiles(), FakeAI(), FakeKnowledge()
    monkeypatch.setattr(image_descriptions, "tables", tables)
    monkeypatch.setattr(image_descriptions, "files", files)
    monkeypatch.setattr(image_descriptions, "ai", ai)
    monkeypatch.setattr(indexing, "tables", tables)
    monkeypatch.setattr(indexing, "knowledge", knowledge)
    monkeypatch.setattr(
        indexing,
        "context",
        SimpleNamespace(org_id=ORG, is_platform_admin=False, organization=SimpleNamespace(is_provider=False)),
    )
    return SimpleNamespace(tables=tables, files=files, ai=ai, knowledge=knowledge)


def _image(env, ref: str, data: bytes, **overrides) -> None:
    path = f"{ORG}/itglue/documents/document-1/{ref}/{ref}.png"
    row = {
        "organization_id": ORG,
        "source_system": "itglue",
        "parent_type": "documents",
        "parent_id": "document-1",
        "file_kind": "document_image",
        "restricted": False,
        "content_type": "image/png",
        "size_bytes": len(data),
        "metadata_registered": True,
        "quarantined": False,
        "integrity_error": None,
        "storage_location": "docs-content",
        "storage_path": path,
        "sha256": _sha(data),
        **overrides,
    }
    env.tables.put("docs-attachments", ref, row)
    env.files.blobs[(row["storage_location"], path)] = data


def _document(env, refs: list[str], **overrides) -> None:
    body = "<h1>VPN</h1><p>Open the VPN settings.</p>" + "".join(
        f'<p><img src="bifrost-attachment:{ref}"></p>' for ref in refs
    )
    env.tables.put(
        "docs-documents",
        "document-1",
        {
            "organization_id": ORG,
            "source_system": "itglue",
            "source_id": "source-1",
            "name": "VPN",
            "content": body,
            "restricted": False,
            **overrides,
        },
    )


@pytest.mark.descriptions_released
def test_sync_inlines_a_new_description_and_caches_it_by_sha(env) -> None:
    _image(env, "img-1", PNG)
    _document(env, ["img-1"])

    result = asyncio.run(indexing.sync_document_index(ORG, "document-1"))

    assert result.indexed is True and result.described == 1 and result.pending_images == 0
    content = env.knowledge.stored[-1]["content"]
    assert "[Screenshot: Windows Settings > Network & Internet > VPN with an Add VPN button]" in content
    assert "<img" not in content and "<h1>" not in content
    call = env.ai.calls[0]
    assert call["response_format"] is ScreenshotDescription
    assert call["files"][0].content_type == "image/png" and call["files"][0].data == PNG
    assert call["org_id"] == ORG
    cached = env.tables.table("docs-image-descriptions")[_sha(PNG)]
    assert cached["contains_credential"] is False
    assert cached["restricted"] is False
    assert cached["description_version"] == DESCRIPTION_VERSION
    assert env.tables.table("docs-index-pending") == {}


@pytest.mark.descriptions_released
def test_released_image_only_document_can_be_described(env) -> None:
    _image(env, "img-1", PNG)
    _document(env, ["img-1"], content='<img src="bifrost-attachment:img-1">')

    result = asyncio.run(indexing.sync_document_index(ORG, "document-1"))

    assert result.indexed is True and result.described == 1
    assert env.knowledge.stored[-1]["content"].startswith("[Screenshot:")
    assert len(env.ai.calls) == 1


@pytest.mark.descriptions_released
def test_cache_hit_skips_both_file_read_and_ai(env) -> None:
    _image(env, "img-1", PNG)
    _document(env, ["img-1"])
    env.tables.put(
        "docs-image-descriptions",
        _sha(PNG),
        {
            "organization_id": ORG,
            "sha256": _sha(PNG),
            "contains_credential": False,
            "description": "Cached: Intune > Devices > Enroll",
            "description_version": DESCRIPTION_VERSION,
        },
    )

    result = asyncio.run(indexing.sync_document_index(ORG, "document-1", image_budget=ImageBudget.inline()))

    assert result.indexed is True and result.described == 0
    assert env.ai.calls == [] and env.files.reads == []
    assert "[Screenshot: Cached: Intune > Devices > Enroll]" in env.knowledge.stored[-1]["content"]


@pytest.mark.descriptions_released
def test_stale_description_version_is_a_cache_miss(env) -> None:
    _image(env, "img-1", PNG)
    _document(env, ["img-1"])
    env.tables.put(
        "docs-image-descriptions",
        _sha(PNG),
        {"organization_id": ORG, "description": "old", "contains_credential": False, "description_version": "0"},
    )

    asyncio.run(indexing.sync_document_index(ORG, "document-1"))

    assert len(env.ai.calls) == 1


@pytest.mark.descriptions_released
def test_credential_flag_removes_document_and_caches_only_the_flag(env) -> None:
    _image(env, "img-1", PNG)
    _document(env, ["img-1"])
    env.ai.results[PNG] = ScreenshotDescription(
        description="Password reset dialog showing the new password", contains_credential=True
    )

    result = asyncio.run(indexing.sync_document_index(ORG, "document-1"))

    assert result.indexed is False and result.reason == "image_credential"
    assert env.knowledge.stored == []
    assert env.knowledge.deleted == [document_key(ORG, "document-1")]
    cached = env.tables.table("docs-image-descriptions")[_sha(PNG)]
    assert cached["contains_credential"] is True
    assert cached["description"] is None

    # The cached flag keeps the document out on later syncs without the AI.
    asyncio.run(indexing.sync_document_index(ORG, "document-1"))
    assert len(env.ai.calls) == 1
    assert env.knowledge.stored == []


@pytest.mark.descriptions_released
def test_secret_shaped_description_is_treated_as_a_credential(env) -> None:
    _image(env, "img-1", PNG)
    _document(env, ["img-1"])
    env.ai.results[PNG] = ScreenshotDescription(
        description="Router admin page. Password: Sup3rSecret!", contains_credential=False
    )

    result = asyncio.run(indexing.sync_document_index(ORG, "document-1"))

    assert result.reason == "image_credential"
    assert env.tables.table("docs-image-descriptions")[_sha(PNG)]["description"] is None
    assert env.knowledge.stored == []


@pytest.mark.descriptions_released
def test_inline_budget_queues_the_rest_and_pickup_finishes_them(env) -> None:
    images = [("img-1", PNG), ("img-2", PNG_2), ("img-3", PNG_3)]
    for ref, data in images:
        _image(env, ref, data)
    _document(env, [ref for ref, _ in images])

    result = asyncio.run(indexing.sync_document_index(ORG, "document-1"))

    assert result.indexed is True
    assert result.described == 2 and result.pending_images == 1
    assert len(env.ai.calls) == 2
    assert env.knowledge.stored[-1]["content"].count("[Screenshot:") == 2
    assert "[Image]" in env.knowledge.stored[-1]["content"]
    pending = env.tables.table("docs-index-pending")["document-1"]
    assert pending["pending_images"] == 1 and pending["attempts"] == 0

    summary = asyncio.run(indexing.docs_describe_pending_images())

    assert summary["completed"] == 1 and summary["images_described"] == 1
    assert len(env.ai.calls) == 3
    assert env.knowledge.stored[-1]["content"].count("[Screenshot:") == 3
    assert env.tables.table("docs-index-pending") == {}


@pytest.mark.descriptions_released
def test_pickup_walks_every_active_organization_for_the_schedule(env, monkeypatch) -> None:
    _image(env, "img-1", PNG)
    _document(env, ["img-1"])
    env.tables.put("docs-index-pending", "document-1", {"organization_id": ORG, "document_id": "document-1", "attempts": 0})
    monkeypatch.setattr(
        indexing,
        "context",
        SimpleNamespace(org_id=None, is_platform_admin=True, organization=None),
    )

    class Organizations:
        async def list(self):
            return [SimpleNamespace(id=ORG, is_active=True), SimpleNamespace(id="org-off", is_active=False)]

    monkeypatch.setattr(indexing, "organizations", Organizations())

    summary = asyncio.run(indexing.docs_describe_pending_images())

    assert summary["organizations"] == 1
    assert summary["completed"] == 1
    assert env.tables.table("docs-index-pending") == {}


@pytest.mark.descriptions_released
def test_failed_descriptions_retry_then_give_up_with_placeholders(env) -> None:
    _image(env, "img-1", PNG)
    _document(env, ["img-1"])
    env.ai.fail = True

    first = asyncio.run(indexing.sync_document_index(ORG, "document-1"))

    assert first.indexed is True and first.failed_images == 1 and first.pending_images == 1
    assert "[Image]" in env.knowledge.stored[-1]["content"]
    for _ in range(indexing.MAX_PICKUP_ATTEMPTS - 1):
        asyncio.run(indexing.docs_describe_pending_images())
        assert env.tables.table("docs-index-pending")["document-1"]["attempts"] >= 1
    summary = asyncio.run(indexing.docs_describe_pending_images())
    assert summary["abandoned"] == 1
    assert env.tables.table("docs-index-pending") == {}


@pytest.mark.descriptions_released
def test_unreadable_image_never_fails_the_sync(env) -> None:
    _image(env, "img-1", PNG)
    _document(env, ["img-1"])
    env.files.fail.add(env.tables.table("docs-attachments")["img-1"]["storage_path"])

    result = asyncio.run(indexing.sync_document_index(ORG, "document-1"))

    assert result.indexed is True and result.pending_images == 1
    assert env.ai.calls == []


@pytest.mark.descriptions_released
def test_unexpected_image_error_never_fails_the_sync(env, monkeypatch) -> None:
    _image(env, "img-1", PNG)
    _document(env, ["img-1"])

    async def boom(*_args, **_kwargs):
        raise RuntimeError("bug")

    monkeypatch.setattr(indexing, "describe_document_images", boom)

    result = asyncio.run(indexing.sync_document_index(ORG, "document-1"))

    assert result.indexed is True
    assert "[Image]" in env.knowledge.stored[-1]["content"]
    assert "document-1" in env.tables.table("docs-index-pending")


def test_restricted_documents_are_never_described(env) -> None:
    _image(env, "img-1", PNG)
    _document(env, ["img-1"], restricted=True)

    result = asyncio.run(indexing.sync_document_index(ORG, "document-1"))

    assert result.indexed is False and result.reason == "restricted"
    assert env.ai.calls == [] and env.files.reads == []
    assert env.tables.table("docs-index-pending") == {}


@pytest.mark.parametrize(
    "overrides",
    [
        {"restricted": True},
        {"storage_location": "docs-restricted-content"},
        {"quarantined": True},
        {"integrity_error": "size mismatch"},
        {"content_type": "image/svg+xml"},
        {"content_type": "application/pdf"},
        {"size_bytes": image_descriptions.MAX_IMAGE_BYTES + 1},
        {"organization_id": "org-b"},
        {"file_kind": "attachment"},
        {"sha256": "not-a-digest"},
        {"storage_path": "org-b/itglue/documents/x/y.png"},
    ],
)
@pytest.mark.descriptions_released
def test_ineligible_images_get_a_placeholder_without_ai(env, overrides) -> None:
    _image(env, "img-1", PNG, **overrides)
    _document(env, ["img-1"])

    result = asyncio.run(indexing.sync_document_index(ORG, "document-1"))

    assert result.indexed is True and result.pending_images == 0
    assert env.ai.calls == [] and env.files.reads == []
    assert "[Image]" in env.knowledge.stored[-1]["content"]


@pytest.mark.descriptions_released
def test_digest_or_signature_mismatch_is_never_described(env) -> None:
    _image(env, "img-1", PNG, sha256=_sha(b"different"))
    _image(env, "img-2", b"GIF89a-not-a-png", sha256=_sha(b"GIF89a-not-a-png"))
    _document(env, ["img-1", "img-2"])

    result = asyncio.run(indexing.sync_document_index(ORG, "document-1"))

    assert result.indexed is True and result.pending_images == 0
    assert env.ai.calls == []


@pytest.mark.descriptions_released
def test_native_editor_image_gets_a_digest_and_description(env) -> None:
    ref = "4b8f6f0e-2a8f-4a33-9a43-7b3d8f0b7a11"
    path = f"{ORG}/bifrost/documents/document-1/{ref}/step.png"
    env.tables.put(
        "docs-attachments",
        ref,
        {
            "organization_id": ORG,
            "source_system": "bifrost",
            "source_id": ref,
            "parent_type": "documents",
            "parent_id": "document-1",
            "file_kind": "attachment",
            "restricted": False,
            "content_type": "image/png",
            "size_bytes": len(PNG),
            "storage_location": "docs-attachments",
            "storage_path": path,
        },
    )
    env.files.blobs[("docs-attachments", path)] = PNG
    _document(env, [ref], source_system="bifrost", status="published")

    result = asyncio.run(indexing.sync_document_index(ORG, "document-1"))

    assert result.described == 1
    assert env.tables.table("docs-attachments")[ref]["sha256"] == _sha(PNG)
    assert _sha(PNG) in env.tables.table("docs-image-descriptions")

    # The remembered digest makes the next sync a pure cache hit.
    env.files.reads.clear()
    asyncio.run(indexing.sync_document_index(ORG, "document-1"))
    assert env.files.reads == [] and len(env.ai.calls) == 1


@pytest.mark.descriptions_released
def test_repair_page_shares_a_larger_budget(env) -> None:
    images = [(f"img-{index}", b"\x89PNG\r\n\x1a\n" + bytes([index]) * 8) for index in range(4)]
    for ref, data in images:
        _image(env, ref, data)
    _document(env, [ref for ref, _ in images])

    summary = asyncio.run(indexing.docs_sync_knowledge_index(ORG))

    assert summary["indexed"] == 1
    assert summary["images_described"] == 4 and summary["images_pending"] == 0
    assert env.tables.table("docs-index-pending") == {}


@pytest.mark.descriptions_released
def test_search_revalidation_never_calls_the_ai(env, monkeypatch) -> None:
    _image(env, "img-1", PNG)
    _document(env, ["img-1"])
    asyncio.run(indexing.sync_document_index(ORG, "document-1"))
    assert len(env.ai.calls) == 1

    async def forbidden(**_kwargs):
        raise AssertionError("search must not call the AI")

    monkeypatch.setattr(image_descriptions.ai, "complete", forbidden)
    reads_before = list(env.files.reads)

    result = asyncio.run(indexing.docs_search_knowledge("vpn settings"))

    assert result["result_count"] == 1
    assert "[Screenshot:" in result["results"][0]["excerpt"]
    assert env.files.reads == reads_before
