"""Customer default record types: organizations follow the default or keep custom access."""

from __future__ import annotations

import asyncio
from types import SimpleNamespace

import pytest
from bifrost.models import Organization

from functions import access
from modules import docs_access

BUILT_IN_DEFAULT = sorted(["documents", "locations", "domains", "ssl-certificates", "flexible-assets:*"])
LEGACY_DEFAULT = sorted([*BUILT_IN_DEFAULT, "passwords"])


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


def test_fresh_default_excludes_passwords_and_preserves_legacy_configuration(store) -> None:
    overview = asyncio.run(access.docs_customer_access_defaults())
    assert overview["default_types"] == BUILT_IN_DEFAULT
    modes = {org["id"]: org for org in overview["organizations"]}
    assert set(modes) == {"org-new", "org-legacy"}
    assert modes["org-new"]["mode"] == "default" and modes["org-new"]["type_keys"] == BUILT_IN_DEFAULT
    assert modes["org-legacy"]["mode"] == "custom" and modes["org-legacy"]["type_keys"] == ["documents"]


def test_daily_sync_materializes_the_default_only_for_following_organizations(store) -> None:
    result = asyncio.run(access.docs_seed_access_defaults())
    assert result["seeded"] == 1
    assert store.org_types("org-new") == BUILT_IN_DEFAULT
    assert store.org_types("org-legacy") == ["documents"]
    assert asyncio.run(access.docs_seed_access_defaults())["seeded"] == 0  # idempotent


def test_upgrade_reconciles_inherited_passwords_and_keeps_explicit_grants(store, monkeypatch) -> None:
    with monkeypatch.context() as old:
        old.setattr(access, "DEFAULT_CUSTOMER_TYPES", LEGACY_DEFAULT)
        asyncio.run(access.docs_seed_access_defaults())
    assert store.org_types("org-new") == LEGACY_DEFAULT
    asyncio.run(access.docs_set_access("org-new", "user", "cust-1", ["passwords"]))
    asyncio.run(access.docs_set_access("org-legacy", "organization", "org-legacy", LEGACY_DEFAULT))
    asyncio.run(access.docs_set_access("provider", "organization", "provider", LEGACY_DEFAULT))
    retained = {key: row for key, row in store.rows.items()
                if row["organization_id"] != "org-new" or row["principal_kind"] != "organization"}
    before = dict(store.rows)
    assert asyncio.run(access.docs_seed_access_defaults(dry_run=True))["seeded"] == 1
    assert store.rows == before
    assert asyncio.run(access.docs_seed_access_defaults())["seeded"] == 1
    assert store.org_types("org-new") == BUILT_IN_DEFAULT
    assert all(store.rows[key] == row for key, row in retained.items())
    after = dict(store.rows)
    assert asyncio.run(access.docs_seed_access_defaults())["seeded"] == 0
    assert store.rows == after

    customer = SimpleNamespace(org_id="org-new", user_id="cust-1", is_platform_admin=False,
                               organization=SimpleNamespace(is_provider=False))
    monkeypatch.setattr(access, "context", customer)
    monkeypatch.setattr(docs_access, "context", customer)
    monkeypatch.setattr(docs_access, "tables", store)
    monkeypatch.setattr(docs_access, "_identity", lambda: (customer.user_id, False))
    assert asyncio.run(access.docs_my_access())["types"] == LEGACY_DEFAULT
    customer.user_id = "cust-2"
    assert asyncio.run(access.docs_my_access())["types"] == BUILT_IN_DEFAULT


def test_global_schedule_excludes_provider_even_without_sdk_flag(store, monkeypatch) -> None:
    provider = "00000000-0000-0000-0000-000000000002"
    customer = "11111111-1111-4111-8111-111111111111"
    scheduled = SimpleNamespace(org_id=None, organization=None, user_id="system", is_platform_admin=True)
    for module in (access, docs_access):
        monkeypatch.setattr(module, "context", scheduled)
    monkeypatch.setattr(docs_access, "_identity", lambda: docs_access._identity_of(scheduled))

    async def list_orgs():
        return [Organization(id=provider, name="Provider"), Organization(id=customer, name="Customer")]

    monkeypatch.setattr(access.organizations, "list", list_orgs)
    for org in (provider, customer):
        asyncio.run(access._replace_grants(org, "organization", org, LEGACY_DEFAULT, "Everyone"))
        asyncio.run(access._set_mode(org, "default"))
    before = dict(store.rows)
    preview = asyncio.run(access.docs_seed_access_defaults(dry_run=True))
    assert preview["following"] == preview["seeded"] == 1
    assert store.rows == before
    assert asyncio.run(access.docs_seed_access_defaults())["seeded"] == 1
    assert store.org_types(customer) == BUILT_IN_DEFAULT
    assert store.org_types(provider) == LEGACY_DEFAULT
    assert asyncio.run(access.docs_seed_access_defaults())["seeded"] == 0


def test_reconciliation_keeps_empty_custom_selection(store) -> None:
    asyncio.run(access.docs_set_access("org-new", "organization", "org-new", []))
    assert asyncio.run(access.docs_seed_access_defaults())["seeded"] == 0
    assert store.org_types("org-new") == []


def test_interrupted_legacy_seeding_and_unmarked_grants_leave_identical_rows(store, monkeypatch) -> None:
    write = store.upsert

    async def fail_mode_write(table, row_id, data, **kwargs):
        if data["principal_kind"] == docs_access.MODE_PRINCIPAL:
            raise RuntimeError("mode write interrupted")
        await write(table, row_id, data, **kwargs)

    original_rows = dict(store.rows)
    with monkeypatch.context() as old:
        old.setattr(access, "DEFAULT_CUSTOMER_TYPES", LEGACY_DEFAULT)
        old.setattr(store, "upsert", fail_mode_write)
        with pytest.raises(RuntimeError, match="mode write interrupted"):
            asyncio.run(access.docs_seed_access_defaults())
    interrupted_rows = dict(store.rows)
    assert store.org_types("org-new") == LEGACY_DEFAULT
    assert all(row["principal_kind"] != docs_access.MODE_PRINCIPAL for row in store.rows.values())

    store.rows = original_rows
    # Model the administrator-written rows from before modes existed, after file-prefix backfill.
    asyncio.run(access._replace_grants("org-new", "organization", "org-new", LEGACY_DEFAULT, "Everyone"))
    assert store.rows == interrupted_rows
    overview = asyncio.run(access.docs_customer_access_defaults())
    org = next(item for item in overview["organizations"] if item["id"] == "org-new")
    assert org["passwords_review_reason"] == "no_confirmed_access_mode"
    assert org["type_keys"] == LEGACY_DEFAULT
    assert asyncio.run(access.docs_seed_access_defaults())["seeded"] == 0
    assert store.rows == interrupted_rows


def test_divergent_marked_grants_remain_until_administrator_resolves_them(store, monkeypatch) -> None:
    with monkeypatch.context() as old:
        old.setattr(access, "DEFAULT_CUSTOMER_TYPES", LEGACY_DEFAULT)
        asyncio.run(access.docs_seed_access_defaults())
    # An interrupted older customization left the previous mode marker in place.
    selected = ["documents", "passwords"]
    asyncio.run(access._replace_grants("org-new", "organization", "org-new", selected))
    before = dict(store.rows)
    overview = asyncio.run(access.docs_customer_access_defaults())
    org = next(item for item in overview["organizations"] if item["id"] == "org-new")
    assert org["passwords_review_reason"] == "grants_differ_from_previous_default"
    assert org["type_keys"] == selected
    assert asyncio.run(access.docs_seed_access_defaults())["seeded"] == 0
    assert store.rows == before

    asyncio.run(access.docs_set_access("org-new", "organization", "org-new", selected))
    overview = asyncio.run(access.docs_customer_access_defaults())
    org = next(item for item in overview["organizations"] if item["id"] == "org-new")
    assert org["mode"] == "custom"
    assert org["passwords_review_reason"] is None
    assert asyncio.run(access.docs_seed_access_defaults())["seeded"] == 0
    assert store.org_types("org-new") == selected

    asyncio.run(access.docs_use_customer_default("org-new"))
    assert store.org_types("org-new") == BUILT_IN_DEFAULT
    asyncio.run(access.docs_set_access("org-new", "user", "allowed-user", ["passwords"]))
    assert asyncio.run(access.docs_seed_access_defaults())["seeded"] == 0
    assert store.org_types("org-new") == BUILT_IN_DEFAULT
    assert any(row["principal_kind"] == "user" and row["principal_id"] == "allowed-user"
               and row["type_key"] == "passwords" for row in store.rows.values())


def test_passwords_review_requires_provider_administrator(store, monkeypatch, docs_roles) -> None:
    before = dict(store.rows)
    docs_roles.members["role-admin"].clear()
    with pytest.raises(access.UserError, match="Administrator"):
        asyncio.run(access.docs_customer_access_defaults())
    docs_roles.members["role-admin"].add("user-1")
    customer = SimpleNamespace(org_id="org-new", user_id="user-1", is_platform_admin=False,
                               organization=SimpleNamespace(is_provider=False))
    monkeypatch.setattr(access, "context", customer)
    monkeypatch.setattr(docs_access, "context", customer)
    with pytest.raises(access.UserError, match="provider"):
        asyncio.run(access.docs_customer_access_defaults())
    assert store.rows == before


def test_changing_the_default_applies_to_followers_and_an_empty_default_stays_empty(store) -> None:
    asyncio.run(access.docs_set_customer_default(["documents", "passwords"]))
    asyncio.run(access.docs_seed_access_defaults())
    assert store.org_types("org-new") == ["documents", "passwords"]
    assert store.org_types("org-legacy") == ["documents"]
    asyncio.run(access.docs_set_customer_default([]))
    asyncio.run(access.docs_seed_access_defaults())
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
    assert store.org_types("org-legacy") == BUILT_IN_DEFAULT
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
