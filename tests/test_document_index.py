import asyncio
from pathlib import Path
from types import SimpleNamespace

import pytest
import yaml

from functions import catalog


def _matches(actual, expected):
    if isinstance(expected, dict) and set(expected) == {"ne"}:
        return actual != expected["ne"]
    return actual == expected


class _Tables:
    def __init__(self, rows: dict[str, list[dict]]) -> None:
        self.rows = rows
        self.calls: list[tuple[str, dict]] = []

    async def query(self, table, where=None, order_by=None, order_dir="asc", limit=100, offset=0, **_):
        self.calls.append((table, dict(where or {})))
        matching = [
            row for row in self.rows.get(table, [])
            if all(_matches(row["data"].get(key), value) for key, value in (where or {}).items())
        ]
        page = matching[offset:offset + limit]
        return SimpleNamespace(
            documents=[SimpleNamespace(id=row["id"], data=row["data"], updated_at=row.get("updated_at")) for row in page],
            total=len(matching),
        )


@pytest.fixture(autouse=True)
def _not_admin(monkeypatch):
    async def no():
        return False
    monkeypatch.setattr(catalog, "caller_is_docs_admin", no)


def _context(org_id: str, provider: bool):
    return SimpleNamespace(
        org_id=org_id,
        is_platform_admin=False,
        organization=SimpleNamespace(is_provider=provider, name=org_id),
    )


def _fixture() -> _Tables:
    return _Tables({
        "docs-document-folders": [
            {"id": "f1", "data": {"organization_id": "org-a", "name": "Network", "icon": "Network", "parent_id": "", "source_system": "itglue", "restricted": False, "raw": {"huge": "x" * 1000}}},
            {"id": "f2", "data": {"organization_id": "org-b", "name": "Other tenant", "parent_id": "", "restricted": False}},
        ],
        "docs-documents": [
            {"id": "d1", "updated_at": "2026-11-01T00:00:00Z", "data": {"organization_id": "org-a", "name": "Firewall", "folder_id": "f1", "source_system": "itglue", "restricted": False, "content": "<p>body</p>", "rendered_content": "<p>body</p>", "raw": {"secret": "no"}, "source_updated_at": "2026-10-01T00:00:00Z"}},
            {"id": "d2", "data": {"organization_id": "org-a", "name": "Old", "folder_id": "", "archived": True}},
            {"id": "d3", "data": {"organization_id": "org-a", "name": "Draft", "folder_id": "", "source_system": "bifrost", "status": "draft", "restricted": True}},
        ],
    })


def test_index_returns_titles_only_for_the_callers_own_organization(monkeypatch) -> None:
    fake = _fixture()
    monkeypatch.setattr(catalog, "context", _context("org-a", provider=False))
    monkeypatch.setattr(catalog, "tables", fake)

    result = asyncio.run(catalog.docs_document_index())

    assert result["organization_id"] == "org-a"
    assert result["folders"][0]["icon"] == "Network"
    assert [folder["id"] for folder in result["folders"]] == ["f1"]
    assert [document["id"] for document in result["documents"]] == ["d1"]
    first = result["documents"][0]
    assert first == {
        "id": "d1", "name": "Firewall", "folder_id": "f1", "source_system": "itglue",
        "status": None, "restricted": False, "updated_at": "2026-10-01T00:00:00Z",
    }
    assert "raw" not in str(result) and "body" not in str(result)
    assert all(where.get("organization_id") == "org-a" for _, where in fake.calls)


def test_customer_cannot_index_another_organization(monkeypatch) -> None:
    monkeypatch.setattr(catalog, "context", _context("org-a", provider=False))
    monkeypatch.setattr(catalog, "tables", _fixture())
    with pytest.raises(catalog.UserError):
        asyncio.run(catalog.docs_document_index("org-b"))


def test_provider_may_index_a_selected_organization(monkeypatch) -> None:
    monkeypatch.setattr(catalog, "context", _context("provider", provider=True))
    monkeypatch.setattr(catalog, "tables", _fixture())
    result = asyncio.run(catalog.docs_document_index("org-b"))
    assert [folder["name"] for folder in result["folders"]] == ["Other tenant"]
    assert result["documents"] == []


def test_provider_must_choose_an_organization(monkeypatch) -> None:
    monkeypatch.setattr(catalog, "context", _context("", provider=True))
    monkeypatch.setattr(catalog, "tables", _fixture())
    with pytest.raises(catalog.UserError):
        asyncio.run(catalog.docs_document_index())


def test_index_is_registered_for_every_docs_role() -> None:
    manifest = yaml.safe_load((Path(__file__).resolve().parents[1] / ".bifrost" / "workflows.yaml").read_text())
    entry = next(item for item in manifest["workflows"].values() if item["function_name"] == "docs_document_index")
    assert entry["path"] == "functions/catalog.py"
    assert entry["type"] == "workflow"
    assert entry["access_level"] == "role_based"
    assert set(entry["role_names"]) == {"Bifrost Docs Reader", "Bifrost Docs Editor", "Bifrost Docs Administrator"}


def test_restricted_titles_appear_only_for_docs_administrators(monkeypatch) -> None:
    async def yes():
        return True
    monkeypatch.setattr(catalog, "context", _context("org-a", provider=False))
    monkeypatch.setattr(catalog, "tables", _fixture())
    monkeypatch.setattr(catalog, "caller_is_docs_admin", yes)
    result = asyncio.run(catalog.docs_document_index())
    assert [document["id"] for document in result["documents"]] == ["d1", "d3"]
    assert result["documents"][1]["restricted"] is True


def test_unclassified_rows_are_hidden_from_non_admins(monkeypatch) -> None:
    fake = _Tables({"docs-document-folders": [], "docs-documents": [{"id": "x", "data": {"organization_id": "org-a", "name": "No flag", "folder_id": ""}}]})
    monkeypatch.setattr(catalog, "context", _context("org-a", provider=False))
    monkeypatch.setattr(catalog, "tables", fake)
    assert asyncio.run(catalog.docs_document_index())["documents"] == []
