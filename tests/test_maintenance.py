import asyncio
from types import SimpleNamespace

import pytest

from functions import maintenance


def test_compaction_only_rewrites_rows_with_included_records(monkeypatch):
    rows = {
        "docs-documents": [
            SimpleNamespace(id="a", data={"organization_id": "o", "raw": {"id": "1", "_included": [{"attributes": {"notes": "x"}}]}}),
            SimpleNamespace(id="b", data={"organization_id": "o", "raw": {"id": "2"}}),
        ],
        "docs-relationships": [
            SimpleNamespace(id="r", data={"organization_id": "o", "raw": {"id": "9", "attributes": {"resource-id": 1, "notes": "secret"}}}),
        ],
    }
    updates = []

    async def query(table, after_document_id="", limit=200, skip_count=True, where=None):
        if table == "docs-migration-runs":
            return SimpleNamespace(documents=[])
        return SimpleNamespace(documents=rows.get(table, []) if not after_document_id else [])

    async def update(table, row_id, data, scope=None):
        updates.append((table, row_id, data["raw"], scope))

    monkeypatch.setattr(maintenance, "context", SimpleNamespace(is_platform_admin=True, organization=None))
    monkeypatch.setattr(maintenance, "tables", SimpleNamespace(query=query, update=update))
    result = asyncio.run(maintenance.docs_compact_stored_sources())
    assert result["done"] is True
    assert [(t, r) for t, r, _, _ in updates] == [("docs-documents", "a"), ("docs-relationships", "r")]
    assert updates[0][2] == {"id": "1"} and updates[0][3] == "o"
    assert "secret" not in str(updates[1][2])


def test_compaction_requires_an_operator(monkeypatch):
    monkeypatch.setattr(maintenance, "context", SimpleNamespace(is_platform_admin=False, organization=SimpleNamespace(is_provider=False)))
    with pytest.raises(maintenance.UserError):
        asyncio.run(maintenance.docs_compact_stored_sources())


def test_compaction_waits_for_active_migrations(monkeypatch):
    async def query(table, **kwargs):
        return SimpleNamespace(documents=[SimpleNamespace(id="run-1", data={"status": "running"})] if table == "docs-migration-runs" else [])
    monkeypatch.setattr(maintenance, "context", SimpleNamespace(is_platform_admin=True, organization=None))
    monkeypatch.setattr(maintenance, "tables", SimpleNamespace(query=query))
    with pytest.raises(maintenance.UserError, match="active"):
        asyncio.run(maintenance.docs_compact_stored_sources())


def _document(content, rendered, sections_html, **extra):
    raw = {
        "id": "7",
        "attributes": {"name": "Guide", "document-folder-id": 3, "content": [], "sections": [{"attributes": {"content": sections_html}}]},
        "_sections": [{"id": "s", "attributes": {
            "content": sections_html, "rendered-content": sections_html,
            "document-images": [{"attributes": {"thumbnail-src": "https://signed.test/x?Signature=1"}}],
        }}],
    }
    return {"organization_id": "o", "source_system": "itglue", "raw": raw, "content": content, "rendered_content": rendered, **extra}


def test_document_compaction_fingerprints_before_slimming_and_drops_the_duplicate_body():
    from modules.migration_core import hydrated_document_content_fingerprint, presentation_fingerprint

    data = _document('<p>Body</p><img src="bifrost-attachment:1">', '<p>Body</p><img src="bifrost-attachment:1">', '<p>Body</p><img src="/developer/images/1">')
    changes = maintenance.compact_row("docs-documents", data)

    assert changes["raw"] == {"id": "7", "attributes": {"name": "Guide", "document-folder-id": 3}}
    assert changes["source_content_fingerprint"] == hydrated_document_content_fingerprint(data["raw"])
    # Same body apart from rewritten image links: still the sync's body.
    assert changes["presentation_fingerprint"] == presentation_fingerprint(data["content"])
    assert changes["rendered_content"] is None
    # Re-running over the slimmed row changes nothing.
    assert maintenance.compact_row("docs-documents", {**data, **changes}) == {}


def test_document_compaction_leaves_local_edits_unfingerprinted():
    edited = _document("<p>Edited here</p>", "<p>Edited here</p>", "<p>Body</p>")
    assert "presentation_fingerprint" not in maintenance.compact_row("docs-documents", edited)
    # A synced body differs from its rendering; edits always write both alike.
    synced = _document("<p>Body</p>", "<p>Body</p>\n", "<p>Other</p>")
    assert "presentation_fingerprint" in maintenance.compact_row("docs-documents", synced)


def test_native_documents_only_lose_the_duplicate_body():
    data = {"organization_id": "o", "source_system": "bifrost", "content": "x", "rendered_content": "x"}
    assert maintenance.compact_row("docs-documents", data) == {"rendered_content": None}


def test_compaction_drops_expiring_image_links_and_duplicate_field_definitions():
    attachment = {"raw": {"id": "1", "attributes": {"name": "a.png", "original-src": "/i/1", "thumbnail-src": "https://s?Signature=1", "slim-src": "https://s?Signature=2"}}}
    assert maintenance.compact_row("docs-attachments", attachment)["raw"] == {"id": "1", "attributes": {"name": "a.png", "original-src": "[REDACTED]"}}
    asset_type = {"raw": {"id": "2", "attributes": {"name": "Wi-Fi"}, "_fields": [{"name": "SSID"}]}, "fields": [{"name": "SSID"}]}
    assert maintenance.compact_row("docs-flexible-asset-types", asset_type)["raw"] == {"id": "2", "attributes": {"name": "Wi-Fi"}}


def test_sync_appended_images_and_empty_bodies_count_as_synced():
    appended = _document('<p>Body</p>\n<img alt="shot.png" src="bifrost-attachment:9">', '<p>Body</p>\n<img alt="shot.png" src="bifrost-attachment:9">', "<p>Body</p>")
    assert "presentation_fingerprint" in maintenance.compact_row("docs-documents", appended)
    empty = _document([], None, "")
    assert "presentation_fingerprint" in maintenance.compact_row("docs-documents", empty)
