import asyncio
from datetime import datetime, timezone

import pytest

from bifrost import UserError
from functions import dash
from modules import dash_tiles, docs_access

from test_exports import FakeTables

AT = datetime(2026, 12, 1, 12, 0, tzinfo=timezone.utc)


def test_build_normalizes_text_and_keeps_html():
    tile = dash_tiles.build("org-a", "halo.tickets", title="  Open\ntickets ", value="12", message="x" * 400,
                            html="<table><tr><td>1</td></tr></table>", link="/org/org-a", at=AT)
    assert tile["title"] == "Open tickets" and tile["status"] == "ok"
    assert len(tile["message"]) == dash_tiles.MAX_TEXT["message"] and tile["message"].endswith("…")
    assert tile["html"].startswith("<table>") and tile["updated_at"] == AT.isoformat()


@pytest.mark.parametrize("kwargs", [
    {"source_key": "Bad Key"}, {"source_key": "x"}, {"status": "red"}, {"title": " "},
    {"link": "javascript:alert(1)"}, {"link": "//evil.example"}, {"link": "http://plain.example"},
    {"html": "x" * (dash_tiles.MAX_HTML_BYTES + 1)},
])
def test_build_rejects_bad_input(kwargs):
    fields = {"source_key": "halo.tickets", "title": "Tickets", **kwargs}
    with pytest.raises(UserError):
        dash_tiles.build("org-a", fields.pop("source_key"), **fields)


def test_put_replaces_one_tile_per_source_and_remove_deletes_it(monkeypatch):
    store = FakeTables({"docs-dash-tiles": {}})
    monkeypatch.setattr(dash_tiles, "tables", store)
    first = asyncio.run(dash_tiles.put("org-a", "halo.tickets", title="Tickets", value="3"))
    second = asyncio.run(dash_tiles.put("org-a", "halo.tickets", title="Tickets", value="4"))
    other = asyncio.run(dash_tiles.put("org-b", "halo.tickets", title="Tickets"))
    assert first == second != other and store.rows["docs-dash-tiles"][first]["value"] == "4"
    assert asyncio.run(dash_tiles.remove("org-a", "halo.tickets")) is True
    assert asyncio.run(dash_tiles.remove("org-a", "halo.tickets")) is False
    assert list(store.rows["docs-dash-tiles"]) == [other]


def test_workflow_requires_provider_docs_admin(monkeypatch):
    store = FakeTables({"docs-dash-tiles": {}})
    monkeypatch.setattr(dash_tiles, "tables", store)

    async def not_admin():
        return False
    monkeypatch.setattr(docs_access, "caller_is_docs_admin", not_admin)
    with pytest.raises(UserError):
        asyncio.run(dash.docs_dash_tile_put("org-a", "halo.tickets", "Tickets"))

    async def admin():
        return True
    monkeypatch.setattr(docs_access, "caller_is_docs_admin", admin)
    # A customer-org Docs Administrator must not write tiles (any org's home page).
    monkeypatch.setattr(docs_access, "caller_is_provider", lambda ctx=None: False)
    with pytest.raises(UserError):
        asyncio.run(dash.docs_dash_tile_put("org-a", "halo.tickets", "Tickets"))
    with pytest.raises(UserError):
        asyncio.run(dash.docs_dash_tile_remove("org-a", "halo.tickets"))

    monkeypatch.setattr(docs_access, "caller_is_provider", lambda ctx=None: True)
    assert asyncio.run(dash.docs_dash_tile_put("org-a", "halo.tickets", "Tickets"))["id"] in store.rows["docs-dash-tiles"]
