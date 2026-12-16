from __future__ import annotations

import asyncio
from types import SimpleNamespace

import pytest

from functions import file_grants


def test_customer_creates_only_own_exact_prefix(monkeypatch):
    writes: list[tuple] = []

    class Tables:
        async def get(self, table, row_id):
            return None

        async def insert(self, table, data, **kwargs):
            writes.append((table, data, kwargs))

    monkeypatch.setattr(file_grants, "tables", Tables())
    monkeypatch.setattr(
        file_grants,
        "context",
        SimpleNamespace(org_id="customer-a", is_platform_admin=False, organization=SimpleNamespace(is_provider=False)),
    )
    result = asyncio.run(file_grants.docs_ensure_file_grant("customer-a"))
    assert result == {"organization_id": "customer-a", "path_prefix": "customer-a", "write_prefix": "customer-a/bifrost"}
    assert writes[0][1] == result

    with pytest.raises(file_grants.UserError, match="own organization"):
        asyncio.run(file_grants.docs_ensure_file_grant("customer-b"))


def test_existing_prefix_must_be_exact(monkeypatch):
    class Tables:
        async def get(self, table, row_id):
            return SimpleNamespace(data={"organization_id": "customer-a", "path_prefix": "customer-b"})

    monkeypatch.setattr(file_grants, "tables", Tables())
    monkeypatch.setattr(
        file_grants,
        "context",
        SimpleNamespace(org_id="customer-a", is_platform_admin=False, organization=SimpleNamespace(is_provider=False)),
    )
    with pytest.raises(file_grants.UserError, match="administrator repair"):
        asyncio.run(file_grants.docs_ensure_file_grant("customer-a"))


def test_existing_grant_gains_the_native_write_prefix(monkeypatch):
    updates: list[tuple] = []

    class Tables:
        async def get(self, table, row_id):
            return SimpleNamespace(data={"organization_id": "customer-a", "path_prefix": "customer-a"})

        async def update(self, table, row_id, data):
            updates.append(data)

    monkeypatch.setattr(file_grants, "tables", Tables())
    monkeypatch.setattr(
        file_grants,
        "context",
        SimpleNamespace(org_id="customer-a", is_platform_admin=False, organization=SimpleNamespace(is_provider=False)),
    )
    asyncio.run(file_grants.docs_ensure_file_grant("customer-a"))
    assert updates == [{"write_prefix": "customer-a/bifrost"}]


def test_write_policy_is_limited_to_native_prefixes():
    from pathlib import Path
    import yaml
    root = Path(__file__).resolve().parents[1] / ".bifrost"
    policies = yaml.safe_load((root / "file-policies.yaml").read_text())["file_policies"]
    text = yaml.safe_dump(policies)
    for location in policies.values():
        for policy in location["policies"]:
            if set(policy["actions"]) & {"write", "delete"} and "path_within_any" in yaml.safe_dump(policy):
                assert "docs_writable_file_paths" in yaml.safe_dump(policy), policy["name"]
    tables = yaml.safe_load((root / "tables.yaml").read_text())["tables"]
    grants = next(t for t in tables.values() if t["name"] == "docs-file-org-grants")
    assert not [p for p in grants["policies"] if "create" in p["actions"] and p["name"] not in {"platform_admin_bypass", "docs_migration_admin"}]
    assert "docs_writable_file_paths" in text
