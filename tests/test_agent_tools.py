"""Staff agent tools: provider-only, scoped by the caller's access, revisioned edits."""

from __future__ import annotations

import asyncio
from types import SimpleNamespace

import pytest

from functions import agent_tools, revisions as revision_workflows
from modules import assets, docs_access, revisions

PROVIDER = SimpleNamespace(org_id="provider", user_id="user-1", name="Pat", is_platform_admin=False, organization=SimpleNamespace(is_provider=True))
CUSTOMER = SimpleNamespace(org_id="org-a", user_id="user-1", name="Cy", is_platform_admin=False, organization=SimpleNamespace(is_provider=False))


class Store:
    def __init__(self, rows):
        self.rows = rows
        self.audits = []

    def _match(self, data, where):
        for key, wanted in (where or {}).items():
            value = data.get(key)
            if isinstance(wanted, dict) and "contains" in wanted:
                if str(wanted["contains"]).lower() not in str(value or "").lower():
                    return False
            elif value != wanted:
                return False
        return True

    async def query(self, table, where=None, limit=100, offset=0, **_):
        items = sorted(((row_id, data) for (name, row_id), data in self.rows.items() if name == table and self._match(data, where)), key=lambda item: item[1].get("name") or "")
        page = [SimpleNamespace(id=row_id, data=dict(data), updated_at="2026-01-01") for row_id, data in items[offset:offset + limit]]
        return SimpleNamespace(documents=page, total=len(items))

    async def get(self, table, row_id, **_):
        data = self.rows.get((table, row_id))
        return SimpleNamespace(id=row_id, data=dict(data)) if data is not None else None

    async def update(self, table, row_id, changes, **_):
        self.rows[(table, row_id)].update(changes)

    async def insert(self, table, data, **_):
        self.audits.append(data)


@pytest.fixture
def env(monkeypatch, revision_store):
    rows = {
        ("docs-passwords", "pw-1"): {"organization_id": "org-a", "name": "O365 admin", "username": "admin@a.com", "restricted": False, "archived": False, "secret_ciphertext": "SECRET", "has_password": True},
        ("docs-passwords", "pw-2"): {"organization_id": "org-b", "name": "Office 365 Global Admin", "restricted": False, "archived": False, "secret_ciphertext": "SECRET2"},
        ("docs-passwords", "pw-3"): {"organization_id": "org-b", "name": "365 break glass", "restricted": True, "archived": False},
        ("docs-passwords", "pw-old"): {"organization_id": "org-a", "name": "Old 365", "restricted": False, "archived": True},
        (assets.ASSETS_TABLE, "cfg-1"): {"organization_id": "org-a", "name": "Legacy server", "traits": {"hostname": "srv-01"}, "flexible_asset_type_id": assets.CONFIGURATION_TYPE_ID, "archived": False},
    }
    store = Store(rows)
    for module in (agent_tools, revision_workflows):
        monkeypatch.setattr(module, "tables", store)
        monkeypatch.setattr(module, "context", PROVIDER)
    monkeypatch.setattr(revisions, "context", PROVIDER)
    monkeypatch.setattr(docs_access, "context", PROVIDER)

    async def list_orgs():
        return [SimpleNamespace(id=org, name=org.upper(), is_active=True, is_provider=org == "provider") for org in ("provider", "org-a", "org-b")]
    monkeypatch.setattr(agent_tools, "organizations", SimpleNamespace(list=list_orgs))
    return SimpleNamespace(store=store, revisions=revision_store)


def test_find_spans_organizations_hides_secrets_and_respects_archive_and_restriction(env, docs_roles) -> None:
    docs_roles.members["role-admin"] = set()  # an Editor: restricted rows are hidden
    found = asyncio.run(agent_tools.docs_agent_find_records("passwords", name_contains="365"))
    names = [item["name"] for item in found["items"]]
    assert names == ["O365 admin", "Office 365 Global Admin"]
    assert all("secret_ciphertext" not in item for item in found["items"])
    assert found["items"][0]["organization_name"] == "ORG-A" and found["items"][0]["url"].endswith("/org/org-a/passwords/pw-1")
    archived = asyncio.run(agent_tools.docs_agent_find_records("passwords", archived=True))
    assert [item["id"] for item in archived["items"]] == ["pw-old"]


def test_get_never_returns_secret_columns(env) -> None:
    record = asyncio.run(agent_tools.docs_agent_get_record("passwords", "pw-1"))
    assert record["record"]["name"] == "O365 admin" and "secret_ciphertext" not in record["record"]
    assert "name" in record["editable_fields"] and "secret_ciphertext" not in record["editable_fields"]


def test_bulk_rename_keeps_revisions_and_reports_failures(env) -> None:
    result = asyncio.run(agent_tools.docs_agent_update_records("passwords", [
        {"record_id": "pw-1", "values": {"name": "Microsoft 365 - Global Admin"}},
        {"record_id": "pw-2", "values": {"secret_ciphertext": "x"}},
        {"record_id": "missing", "values": {"name": "x"}},
    ]))
    assert result["updated"] == 1 and result["failed"] == 2
    assert env.store.rows[("docs-passwords", "pw-1")]["name"] == "Microsoft 365 - Global Admin"
    assert env.store.rows[("docs-passwords", "pw-2")]["secret_ciphertext"] == "SECRET2"
    assert len(env.revisions.rows) == 1


def test_archive_and_restore_records(env) -> None:
    result = asyncio.run(agent_tools.docs_agent_set_archived("configurations", ["cfg-1"]))
    assert result["changed"] == ["cfg-1"] and env.store.rows[(assets.ASSETS_TABLE, "cfg-1")]["archived"] is True
    assert asyncio.run(agent_tools.docs_agent_set_archived("configurations", ["cfg-1"]))["unchanged"] == ["cfg-1"]
    asyncio.run(agent_tools.docs_agent_set_archived("configurations", ["cfg-1"], archived=False))
    assert env.store.rows[(assets.ASSETS_TABLE, "cfg-1")]["archived"] is False


def test_customers_and_readers_are_refused(env, monkeypatch, docs_roles) -> None:
    monkeypatch.setattr(agent_tools, "context", CUSTOMER)
    monkeypatch.setattr(docs_access, "context", CUSTOMER)
    with pytest.raises(docs_access.UserError, match="provider staff only"):
        asyncio.run(agent_tools.docs_agent_find_records("passwords"))
    monkeypatch.setattr(agent_tools, "context", PROVIDER)
    monkeypatch.setattr(docs_access, "context", PROVIDER)
    docs_roles.members = {"role-admin": set(), "role-editor": set(), "role-reader": {"user-1"}}
    asyncio.run(agent_tools.docs_agent_find_records("passwords"))  # Readers may look
    with pytest.raises(docs_access.UserError):
        asyncio.run(agent_tools.docs_agent_update_records("passwords", [{"record_id": "pw-1", "values": {"name": "x"}}]))
    with pytest.raises(docs_access.UserError):
        asyncio.run(agent_tools.docs_agent_set_archived("configurations", ["cfg-1"]))


def test_staff_limits_narrow_what_the_agent_sees(env, monkeypatch) -> None:
    async def limited():
        return {assets.CONFIGURATION_TYPE_ID}, {"org-a"}
    monkeypatch.setattr(docs_access, "staff_scope", limited)
    with pytest.raises(docs_access.UserError, match="kind of record"):
        asyncio.run(agent_tools.docs_agent_find_records("passwords"))
    with pytest.raises(docs_access.UserError, match="organization"):
        asyncio.run(agent_tools.docs_agent_find_records("configurations", organization_id="org-b"))
    orgs = asyncio.run(agent_tools.docs_agent_list_organizations())
    assert [org["id"] for org in orgs["organizations"]] == ["org-a"]


def test_staff_metadata_edits_use_the_document_workflow_and_exclude_status(env, monkeypatch):
    calls = []

    async def update(record_id, **kwargs):
        calls.append((record_id, kwargs))

    monkeypatch.setattr(agent_tools, "docs_update_document", update)
    result = asyncio.run(agent_tools.docs_agent_update_records("documents", [
        {"record_id": "doc-1", "values": {"owner": "Ops", "next_review_at": "2027-04-01"}},
        {"record_id": "doc-2", "values": {"status": "published"}},
    ]))
    assert result["updated"] == 1 and result["failed"] == 1
    assert calls == [("doc-1", {"metadata": {"owner": "Ops", "next_review_at": "2027-04-01"}})]
