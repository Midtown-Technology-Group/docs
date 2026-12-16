"""Customer default record types: organizations follow the default or keep custom access."""

from __future__ import annotations

import asyncio
from types import SimpleNamespace

import pytest

from functions import access
from modules import docs_access

EVERYTHING = sorted(docs_access.DEFAULT_CUSTOMER_TYPES)


class Grants:
    def __init__(self) -> None:
        self.rows: dict[str, dict] = {}

    async def query(self, table, where=None, limit=500, offset=0, **_):
        items = [SimpleNamespace(id=key, data=dict(value)) for key, value in sorted(self.rows.items())
                 if all(value.get(k) == v for k, v in (where or {}).items())]
        return SimpleNamespace(documents=items[offset:offset + limit])

    async def upsert(self, table, row_id, data, **_):
        self.rows[row_id] = dict(data)

    async def delete_document(self, table, row_id, **_):
        self.rows.pop(row_id, None)

    def org_types(self, org):
        return sorted(row["type_key"] for row in self.rows.values() if row["organization_id"] == org and row["principal_kind"] == "organization")


@pytest.fixture
def store(monkeypatch):
    grants = Grants()
    provider = SimpleNamespace(org_id="provider", user_id="user-1", is_platform_admin=False, organization=SimpleNamespace(is_provider=True))
    for module in (access, docs_access):
        monkeypatch.setattr(module, "context", provider)
    monkeypatch.setattr(access, "tables", grants)

    async def list_orgs():
        return [SimpleNamespace(id="provider", name="Provider", is_provider=True, is_active=True),
                SimpleNamespace(id="org-new", name="New Co", is_provider=False, is_active=True),
                SimpleNamespace(id="org-legacy", name="Legacy Co", is_provider=False, is_active=True)]
    monkeypatch.setattr(access, "organizations", SimpleNamespace(list=list_orgs))
    # org-legacy was configured before defaults existed: it has organization-wide rows and no mode.
    asyncio.run(access._replace_grants("org-legacy", "organization", "org-legacy", ["documents"], "Everyone"))
    return grants


def test_default_is_everything_and_legacy_configuration_is_kept_as_custom(store) -> None:
    overview = asyncio.run(access.docs_customer_access_defaults())
    assert overview["default_types"] == EVERYTHING
    modes = {org["id"]: org for org in overview["organizations"]}
    assert set(modes) == {"org-new", "org-legacy"}
    assert modes["org-new"]["mode"] == "default" and modes["org-new"]["type_keys"] == EVERYTHING
    assert modes["org-legacy"]["mode"] == "custom" and modes["org-legacy"]["type_keys"] == ["documents"]


def test_daily_sync_materializes_the_default_only_for_following_organizations(store) -> None:
    result = asyncio.run(access.docs_seed_access_defaults())
    assert result["seeded"] == 1
    assert store.org_types("org-new") == EVERYTHING
    assert store.org_types("org-legacy") == ["documents"]
    assert asyncio.run(access.docs_seed_access_defaults())["seeded"] == 0  # idempotent


def test_changing_the_default_applies_to_followers_and_an_empty_default_stays_empty(store) -> None:
    asyncio.run(access.docs_set_customer_default(["documents", "passwords"]))
    assert store.org_types("org-new") == ["documents", "passwords"]
    assert store.org_types("org-legacy") == ["documents"]
    asyncio.run(access.docs_set_customer_default([]))
    assert asyncio.run(access._default_types()) == []
    assert store.org_types("org-new") == []
    # The default rows live in the provider organization and grant nothing there.
    assert store.org_types("provider") == []


def test_customizing_and_returning_to_the_default(store) -> None:
    asyncio.run(access.docs_seed_access_defaults())
    asyncio.run(access.docs_set_access("org-new", "organization", "org-new", ["locations"]))
    asyncio.run(access.docs_set_customer_default(["documents"]))
    assert store.org_types("org-new") == ["locations"]  # custom organizations keep their types
    asyncio.run(access.docs_use_customer_default("org-new"))
    assert store.org_types("org-new") == ["documents"]
    with pytest.raises(access.UserError):
        asyncio.run(access.docs_use_customer_default("provider"))


def test_reset_puts_every_customer_on_the_default_and_can_clear_personal_grants(store) -> None:
    asyncio.run(access.docs_set_access("org-legacy", "user", "u-9", ["passwords"], "Pat"))
    asyncio.run(access.docs_reset_customer_access())
    assert store.org_types("org-legacy") == EVERYTHING
    assert any(row["principal_kind"] == "user" for row in store.rows.values())
    result = asyncio.run(access.docs_reset_customer_access(remove_personal_grants=True))
    assert result["personal_grants_removed"] == 1
    assert not any(row["principal_kind"] == "user" for row in store.rows.values())


def test_mode_and_default_rows_never_grant_access(store, monkeypatch) -> None:
    asyncio.run(access.docs_set_customer_default(["documents"]))
    asyncio.run(access.docs_seed_access_defaults())
    customer = SimpleNamespace(org_id="org-new", user_id="cust-1", is_platform_admin=False, organization=SimpleNamespace(is_provider=False))
    monkeypatch.setattr(docs_access, "context", customer)
    monkeypatch.setattr(docs_access, "tables", store)
    monkeypatch.setattr(docs_access, "_identity", lambda: ("cust-1", False))
    assert asyncio.run(docs_access.allowed_types("org-new")) == {"documents"}
