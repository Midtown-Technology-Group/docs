import asyncio
import base64
import binascii
import zlib

import pytest

from bifrost import UserError
from functions import integration_sources
from test_exports import FakeTables


def _png(width=1, height=1):
    def chunk(kind, data):
        return len(data).to_bytes(4, "big") + kind + data + binascii.crc32(kind + data).to_bytes(4, "big")
    scanline = b"\x00" + b"\x00\x00\x00\x00" * width
    raw = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", width.to_bytes(4, "big") + height.to_bytes(4, "big") + b"\x08\x06\x00\x00\x00") + chunk(b"IDAT", zlib.compress(scanline * height)) + chunk(b"IEND", b"")
    return "data:image/png;base64," + base64.b64encode(raw).decode()


def test_source_keys_allow_one_character_but_exclude_reserved_names():
    assert integration_sources._source_key("x") == "x"
    assert integration_sources._source_key("docs") is None


@pytest.fixture
def store(monkeypatch):
    tables = FakeTables({
        "docs-assets": {
            "ninja": {"organization_id": "org-a", "source_system": "ninjaone", "flexible_asset_type_id": "other", "restricted": False,
                      "integration_cards": {"ninjaone": {"title": "Device", "fields": {"state": "Online"}}, "bifrost": {"title": "Ignore", "fields": {"x": "x"}}}},
            "legacy": {"organization_id": "org-a", "source_system": "halo", "flexible_asset_type_id": "other", "restricted": False,
                       "integration_card": {"title": "Tickets", "fields": {"id": "42"}}},
            "hidden": {"organization_id": "org-hidden", "source_system": "secret", "flexible_asset_type_id": "other", "restricted": False,
                       "integration_cards": {"secret": {"title": "Secret", "fields": {"x": "x"}}}},
        },
        "docs-dash-tiles": {
            "tile-1": {"organization_id": "org-a", "source_key": "ninjaone.alerts", "type_key": "flexible-assets", "restricted": False},
            "tile-2": {"organization_id": "org-a", "source_key": "halo.open-tickets", "type_key": "flexible-assets", "restricted": False},
            "tile-3": {"organization_id": "org-a", "source_key": "docs.health", "type_key": "flexible-assets", "restricted": False},
            "tile-4": {"organization_id": "org-hidden", "source_key": "secret.status", "type_key": "flexible-assets", "restricted": False},
        },
        "docs-integration-sources": {
            "ninjaone": {"source_key": "ninjaone", "name": "NinjaOne Monitor", "icon": "Monitor"},
        },
    })
    monkeypatch.setattr(integration_sources, "tables", tables)

    async def provider_admin(_action):
        return None
    monkeypatch.setattr(integration_sources.docs_access, "require_provider_admin", provider_admin)

    async def staff_scope():
        return None, {"org-a"}
    monkeypatch.setattr(integration_sources.docs_access, "staff_scope", staff_scope)
    return tables


def test_admin_list_discovers_visible_asset_and_tile_sources_without_reserved_or_tenant_leaks(store):
    result = asyncio.run(integration_sources.docs_integration_sources_admin_list())
    assert result == {"sources": [
        {"source_key": "halo", "name": "Halo", "icon": "Activity", "asset_count": 1, "tile_count": 1},
        {"source_key": "ninjaone", "name": "NinjaOne Monitor", "icon": "Monitor", "asset_count": 1, "tile_count": 1},
    ]}


def test_save_requires_a_discovered_source_and_validates_builtin_or_small_png_icon(store):
    saved = asyncio.run(integration_sources.docs_integration_sources_save("halo", "  Halo PSA  ", _png()))
    assert saved == {"source_key": "halo", "name": "Halo PSA", "icon": _png(), "asset_count": 1, "tile_count": 1}
    assert store.rows["docs-integration-sources"]["halo"]["name"] == "Halo PSA"
    with pytest.raises(UserError, match="built-in icon"):
        asyncio.run(integration_sources.docs_integration_sources_save("halo", "Halo", "https://example.test/logo.png"))
    with pytest.raises(UserError, match="available"):
        asyncio.run(integration_sources.docs_integration_sources_save("unknown", "Unknown", "Activity"))


def test_reader_branding_is_role_guarded_and_bounded_to_requested_keys(store, monkeypatch):
    calls = []
    queries = []
    query = store.query

    async def requested_only(table, **kwargs):
        queries.append((table, kwargs))
        return await query(table, **kwargs)
    monkeypatch.setattr(store, "query", requested_only)

    async def docs_user(action):
        calls.append(action)
    monkeypatch.setattr(integration_sources.docs_access, "require_docs_user", docs_user)
    result = asyncio.run(integration_sources.docs_integration_source_branding(["ninjaone", "halo", "secret", "ninjaone", "bifrost"]))
    assert calls == ["Reading integration branding"]
    assert result == {"sources": {
        "ninjaone": {"name": "NinjaOne Monitor", "icon": "Monitor"},
    }}
    assert queries == [("docs-integration-sources", {"document_ids": ["halo", "ninjaone", "secret"], "limit": 3, "skip_count": True})]
    with pytest.raises(UserError, match="at most"):
        asyncio.run(integration_sources.docs_integration_source_branding([f"x{i}" for i in range(101)]))


def test_customer_admin_cannot_discover_or_change_shared_branding(monkeypatch):
    async def admin():
        return True

    monkeypatch.setattr(integration_sources.docs_access, "caller_is_docs_admin", admin)
    monkeypatch.setattr(integration_sources.docs_access, "caller_is_provider", lambda *_: False)
    for call in (integration_sources.docs_integration_sources_admin_list,
                 lambda: integration_sources.docs_integration_sources_save("halo", "Halo", "Activity")):
        with pytest.raises(UserError, match="provider"):
            asyncio.run(call())


def test_rejects_oversized_or_damaged_logos_before_save(store):
    for logo in (_png(513, 1), _png()[:-8], "data:image/png;base64," + "A" * 50000):
        with pytest.raises(UserError, match="PNG"):
            asyncio.run(integration_sources.docs_integration_sources_save("halo", "Halo", logo))
    assert "halo" not in store.rows["docs-integration-sources"]
