"""Provider staff limits: record types and organizations for individual staff."""

from __future__ import annotations

import asyncio
from pathlib import Path
from types import SimpleNamespace

import pytest
import yaml

from functions import staff_access
from modules import docs_access

ROOT = Path(__file__).resolve().parents[1]
PROVIDER = "provider-org"


class StaffTables:
    def __init__(self) -> None:
        self.rows: dict[str, dict] = {}

    async def query(self, table, where=None, limit=500, offset=0, **_):
        assert table == docs_access.STAFF_TABLE
        items = [(key, value) for key, value in sorted(self.rows.items()) if all(value.get(k) == v for k, v in (where or {}).items())]
        return SimpleNamespace(documents=[SimpleNamespace(id=key, data=dict(value)) for key, value in items[offset:offset + limit]])

    async def upsert(self, table, doc_id, data, scope=None, **_):
        assert scope == PROVIDER
        self.rows[doc_id] = dict(data)

    async def delete_document(self, table, doc_id, scope=None, **_):
        self.rows.pop(doc_id, None)


@pytest.fixture
def env(monkeypatch, docs_roles):
    store = StaffTables()
    ctx = SimpleNamespace(org_id=PROVIDER, user_id="admin-1", is_platform_admin=False, organization=SimpleNamespace(is_provider=True))
    for module in (staff_access, docs_access):
        monkeypatch.setattr(module, "context", ctx)
        monkeypatch.setattr(module, "tables", store)
    docs_roles.members = {"role-admin": {"admin-1"}, "role-editor": {"tech-1"}, "role-reader": {"reader-1"}}

    async def list_users(org_id=None):
        return [SimpleNamespace(id=uid, name=uid, email=f"{uid}@example.com", is_active=True, is_superuser=False) for uid in ("admin-1", "tech-1", "reader-1")]

    async def list_orgs():
        return [SimpleNamespace(id=org, is_active=True) for org in (PROVIDER, "org-a", "org-b")]

    monkeypatch.setattr(staff_access, "users", SimpleNamespace(list=list_users))
    monkeypatch.setattr(staff_access, "organizations", SimpleNamespace(list=list_orgs))
    monkeypatch.setattr(staff_access, "roles", docs_access.roles)
    return SimpleNamespace(store=store, ctx=ctx)


def _as(env, monkeypatch, user_id):
    monkeypatch.setattr(docs_access, "_identity", lambda: (user_id, False))


def test_file_prefixes_cover_each_org_and_type_segment() -> None:
    assert staff_access.file_prefixes(None, ["org-a"]) == ["org-a"]
    assert staff_access.file_prefixes(["passwords", "flexible-assets:*"], ["org-a"]) == [
        "org-a/bifrost/configurations", "org-a/bifrost/flexible_assets", "org-a/bifrost/passwords",
        "org-a/itglue/configurations", "org-a/itglue/flexible_assets", "org-a/itglue/passwords"]


def test_staff_are_unlimited_until_an_administrator_limits_them(env, monkeypatch) -> None:
    _as(env, monkeypatch, "tech-1")
    assert asyncio.run(docs_access.allowed_types("org-a")) is None

    _as(env, monkeypatch, "admin-1")
    asyncio.run(staff_access.docs_set_staff_access("tech-1", type_keys=["documents"], organization_ids=["org-a"]))

    _as(env, monkeypatch, "tech-1")
    assert asyncio.run(docs_access.allowed_types("org-a")) == {"documents"}
    assert asyncio.run(docs_access.allowed_types("org-b")) == set()
    assert asyncio.run(docs_access.organization_allowed("org-b")) is False
    with pytest.raises(docs_access.UserError):
        asyncio.run(docs_access.require_type("org-a", "passwords"))
    paths = sorted(row["value"] for row in env.store.rows.values() if row["kind"] == "path")
    assert paths == ["org-a/bifrost/documents", "org-a/itglue/documents"]


def test_an_empty_selection_means_none_not_everything(env, monkeypatch) -> None:
    _as(env, monkeypatch, "admin-1")
    asyncio.run(staff_access.docs_set_staff_access("reader-1", type_keys=[]))
    _as(env, monkeypatch, "reader-1")
    assert asyncio.run(docs_access.allowed_types("org-a")) == set()


def test_administrators_are_never_limited_and_clearing_restores_access(env, monkeypatch) -> None:
    _as(env, monkeypatch, "admin-1")
    asyncio.run(staff_access.docs_set_staff_access("admin-1", type_keys=["documents"]))
    assert asyncio.run(docs_access.allowed_types("org-a")) is None  # Administrators bypass limits

    asyncio.run(staff_access.docs_set_staff_access("tech-1", type_keys=["documents"], organization_ids=["org-a"]))
    asyncio.run(staff_access.docs_set_staff_access("tech-1", type_keys=None, organization_ids=None))
    assert not [row for row in env.store.rows.values() if row["user_id"] == "tech-1"]
    _as(env, monkeypatch, "tech-1")
    assert asyncio.run(docs_access.allowed_types("org-b")) is None


def test_only_provider_administrators_manage_staff_limits(env, monkeypatch) -> None:
    _as(env, monkeypatch, "tech-1")
    with pytest.raises(docs_access.UserError):
        asyncio.run(staff_access.docs_set_staff_access("reader-1", type_keys=["documents"]))
    _as(env, monkeypatch, "admin-1")
    with pytest.raises(docs_access.UserError, match="provider organization"):
        asyncio.run(staff_access.docs_set_staff_access("someone-else", type_keys=["documents"]))
    with pytest.raises(docs_access.UserError, match="Unknown record types"):
        asyncio.run(staff_access.docs_set_staff_access("tech-1", type_keys=["bogus"]))


def test_overview_reports_roles_and_limits(env, monkeypatch) -> None:
    _as(env, monkeypatch, "admin-1")
    asyncio.run(staff_access.docs_set_staff_access("tech-1", organization_ids=["org-a"]))
    staff = {person["id"]: person for person in asyncio.run(staff_access.docs_staff_access_overview())["staff"]}
    assert staff["admin-1"]["unlimited"] is True and staff["admin-1"]["role"] == docs_access.ADMIN_ROLE
    assert staff["tech-1"]["role"] == docs_access.EDITOR_ROLE
    assert staff["tech-1"]["organization_ids"] == ["org-a"] and staff["tech-1"]["type_keys"] is None
    assert staff["reader-1"]["role"] == docs_access.READER_ROLE


def test_every_provider_record_branch_applies_staff_limits() -> None:
    tables = yaml.safe_load((ROOT / ".bifrost/tables.yaml").read_text())["tables"]
    claims = {claim["name"] for claim in yaml.safe_load((ROOT / ".bifrost/claims.yaml").read_text())["claims"].values()}
    assert {"docs_staff_types_limited", "docs_staff_types", "docs_staff_orgs_limited", "docs_staff_orgs", "docs_staff_limited", "docs_staff_file_paths"} <= claims

    def provider_branches(node, found):
        if isinstance(node, dict):
            for key, value in node.items():
                if key == "or" and isinstance(value, list):
                    for item in value:
                        if item == {"user": "is_provider_org"}:
                            found.append("bare")
                        elif isinstance(item, dict) and "and" in item and {"user": "is_provider_org"} in item["and"]:
                            found.append("scoped" if "docs_staff_orgs" in yaml.safe_dump(item) else "admin-only")
                provider_branches(value, found)
        elif isinstance(node, list):
            for item in node:
                provider_branches(item, found)
        return found

    for table in tables.values():
        if table["name"] in ("docs-type-grants", "docs-file-org-grants"):
            continue
        for policy in table["policies"]:
            assert "bare" not in provider_branches(policy["when"], []), (table["name"], policy["name"])
    files = (ROOT / ".bifrost/file-policies.yaml").read_text()
    assert files.count("docs_staff_file_paths") == 2 and files.count("docs_staff_limited") == 2


def _global_schedule_run(env, monkeypatch) -> None:
    """A globally installed Solution's schedule: a platform-admin identity and no organization.

    The SDK's organization entries carry no provider flag, so nothing here offers one.
    """
    env.ctx.org_id, env.ctx.organization, env.ctx.is_platform_admin = None, None, True
    monkeypatch.setattr(docs_access, "_identity_of", lambda ctx: ("identity-1", True))

    async def ready():
        return None

    monkeypatch.setattr(staff_access.assets, "require_ready", ready)


def _limit_rows(organization_id: str) -> dict[str, dict]:
    row = {"organization_id": organization_id, "user_id": "tech-1"}
    return {f"{organization_id}-marker": {**row, "kind": docs_access.TYPES_LIMITED, "value": "tech-1"},
            f"{organization_id}-type": {**row, "kind": "type", "value": "documents"}}


def test_global_schedule_refreshes_limits_in_the_provider_organization(env, monkeypatch) -> None:
    env.store.rows.update(_limit_rows(PROVIDER))
    _global_schedule_run(env, monkeypatch)
    assert asyncio.run(staff_access.docs_refresh_staff_file_paths()) == {"refreshed": 1}
    rows = list(env.store.rows.values())
    assert {row["organization_id"] for row in rows} == {PROVIDER}
    assert "org-b/itglue/documents" in {row["value"] for row in rows if row["kind"] == "path"}


def test_global_schedule_without_limits_has_nothing_to_refresh(env, monkeypatch) -> None:
    _global_schedule_run(env, monkeypatch)
    assert asyncio.run(staff_access.docs_refresh_staff_file_paths()) == {"refreshed": 0}
    assert env.store.rows == {}


def test_global_schedule_refuses_limits_owned_by_several_organizations(env, monkeypatch) -> None:
    before = {**_limit_rows(PROVIDER), **_limit_rows("org-a")}
    env.store.rows.update(before)
    _global_schedule_run(env, monkeypatch)
    with pytest.raises(staff_access.UserError, match="one provider organization"):
        asyncio.run(staff_access.docs_refresh_staff_file_paths())
    assert env.store.rows == before


def test_a_run_without_an_organization_or_admin_identity_is_still_refused(env, monkeypatch) -> None:
    env.store.rows.update(_limit_rows(PROVIDER))
    _global_schedule_run(env, monkeypatch)
    monkeypatch.setattr(docs_access, "_identity_of", lambda ctx: ("someone", False))
    with pytest.raises(staff_access.UserError, match="managed in the provider organization"):
        asyncio.run(staff_access.docs_refresh_staff_file_paths())
