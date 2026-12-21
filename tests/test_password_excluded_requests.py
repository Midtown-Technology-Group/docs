"""A run without the Passwords resource type never asks IT Glue for password records."""

from __future__ import annotations

from types import SimpleNamespace

import pytest

from functions import migration
from modules.migration_core import RESOURCE_SPECS, request_include


def _spec(name: str):
    return next(item for item in RESOURCE_SPECS if item.name == name)


def test_password_relationship_is_dropped_only_when_passwords_are_excluded() -> None:
    flexible = _spec("flexible_assets")

    assert request_include(flexible, passwords_selected=False) == "attachments,related_items"
    assert request_include(flexible, passwords_selected=True) == "attachments,passwords,related_items"
    for spec in RESOURCE_SPECS:
        if spec.name == "flexible_assets":
            continue
        # No other resource requests the password relationship, so nothing else changes.
        assert request_include(spec, passwords_selected=False) == (spec.include or None)
        assert request_include(spec, passwords_selected=True) == (spec.include or None)
    for spec in RESOURCE_SPECS:
        assert "passwords" not in (request_include(spec, passwords_selected=False) or "").split(",")


class _DetailClient:
    def __init__(self) -> None:
        self.params: list[dict] = []

    async def get_document(self, path, params=None):
        self.params.append(dict(params or {}))
        return {"data": {"id": "fa-1", "attributes": {"organization-id": "1000001"}}, "included": []}


@pytest.mark.asyncio
async def test_flexible_asset_detail_omits_passwords_by_default() -> None:
    client = _DetailClient()

    await migration._hydrate_resource(
        client, _spec("flexible_assets"), {"id": "fa-1"}, source_org_id="1000001"
    )

    assert client.params == [{"include": "attachments,related_items"}]


@pytest.mark.asyncio
async def test_flexible_asset_detail_keeps_passwords_when_the_run_selects_them() -> None:
    client = _DetailClient()

    await migration._hydrate_resource(
        client, _spec("flexible_assets"), {"id": "fa-1"}, source_org_id="1000001",
        passwords_selected=True,
    )

    assert client.params == [{"include": "attachments,passwords,related_items"}]


@pytest.mark.asyncio
async def test_processing_forwards_the_run_password_selection_to_detail_requests(monkeypatch) -> None:
    seen: list[bool] = []
    source = {"id": "fa-1", "attributes": {"name": "Router", "flexible-asset-type-id": "type-1", "traits": {}}}

    async def hydrate(*args, passwords_selected=False, **kwargs):
        seen.append(passwords_selected)
        return source, [], []

    async def get(table, row_id):
        if table == "docs-flexible-asset-types":
            return SimpleNamespace(data={"fields": []})
        return None

    async def no_op(*args, **kwargs):
        return None

    monkeypatch.setattr(migration.tables, "get", get)
    monkeypatch.setattr(migration.tables, "upsert", no_op)
    monkeypatch.setattr(migration.tables, "update", no_op)
    monkeypatch.setattr(migration, "_hydrate_resource", hydrate)
    monkeypatch.setattr(migration, "_prune_owned_children", no_op)

    for selected in (False, True):
        result = await migration._process_resource(
            object(), "run-1", "1000001", "org-a", _spec("flexible_assets"), source, "bulk",
            passwords_selected=selected,
        )
        assert result == "succeeded"

    assert seen == [False, True]


@pytest.mark.asyncio
async def test_password_kind_traits_stay_redacted_without_included_password_records(monkeypatch) -> None:
    """Dropping the relationship must not weaken trait redaction: field kinds still decide."""
    source = {
        "id": "fa-1",
        "type": "flexible-assets",
        "attributes": {
            "name": "Firewall",
            "flexible-asset-type-id": "type-9",
            "traits": {"admin-password": "synthetic-never-store", "hostname": "fw-01",
                       "unknown-field": "synthetic-unknown"},
        },
    }
    upserts: list[tuple[str, str, dict]] = []

    async def get(table, row_id):
        if table == "docs-flexible-asset-types":
            return SimpleNamespace(data={"fields": [
                {"id": "f-1", "type": "flexible-asset-fields",
                 "attributes": {"name": "Admin Password", "name-key": "admin-password", "kind": "Password"}},
                {"id": "f-2", "type": "flexible-asset-fields",
                 "attributes": {"name": "Hostname", "name-key": "hostname", "kind": "Text"}},
            ]})
        return None

    async def upsert(table, row_id, data):
        upserts.append((table, row_id, data))

    async def no_op(*args, **kwargs):
        return None

    async def hydrate(*args, **kwargs):
        return source, [], []

    monkeypatch.setattr(migration.tables, "get", get)
    monkeypatch.setattr(migration.tables, "upsert", upsert)
    monkeypatch.setattr(migration.tables, "update", no_op)
    monkeypatch.setattr(migration, "_hydrate_resource", hydrate)
    monkeypatch.setattr(migration, "_prune_owned_children", no_op)

    result = await migration._process_resource(
        object(), "run-1", "1000001", "org-a", _spec("flexible_assets"), source, "bulk"
    )

    assert result == "succeeded"
    row = next(data for table, _, data in upserts if table == "docs-assets")
    assert row["traits"]["admin-password"] == "[REDACTED]"
    assert row["traits"]["unknown-field"] == "[REDACTED]"
    assert row["traits"]["hostname"] == "fw-01"
    assert "synthetic-never-store" not in str(row)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("resource_types", "expected"),
    [
        (["flexible_assets"], "attachments,related_items"),
        (["flexible_assets", "passwords"], "attachments,passwords,related_items"),
    ],
)
async def test_flexible_asset_list_requests_follow_the_run_selection(
    monkeypatch, resource_types, expected
) -> None:
    run = {
        "status": "queued",
        "resource_types": resource_types,
        "mode": "bulk",
        "cursors": {},
        "counts": {},
        "reconciliation_counts": {},
    }
    list_params: list[dict] = []

    async def get_run(run_id):
        return SimpleNamespace(id=run_id, data=run), run

    async def update_run(run_id, changes):
        run.update(changes)
        return run

    async def resolve_mappings(current_run):
        return [("1000001", "org-a")]

    async def get_integration(name, scope):
        return SimpleNamespace(entity_id="1000001", config={"api_key": "not-a-real-key"})

    async def no_op(*args, **kwargs):
        return None

    async def true(*args, **kwargs):
        return True

    async def false(*args, **kwargs):
        return False

    async def item_counts(*args, **kwargs):
        return {"failed": 0}

    async def reconcile(*args, **kwargs):
        return {"deleted": 0}

    async def type_ids(*args, **kwargs):
        return ["type-1"]

    class Client:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return None

        async def iter_pages(self, endpoint, *, params, start_page):
            list_params.append((endpoint, dict(params)))
            if False:
                yield None

    monkeypatch.setattr(migration, "_get_run", get_run)
    monkeypatch.setattr(migration, "_update_run", update_run)
    monkeypatch.setattr(migration, "_resolve_organization_mappings", resolve_mappings)
    monkeypatch.setattr(migration.integrations, "get", get_integration)
    monkeypatch.setattr(migration, "_write_audit", no_op)
    monkeypatch.setattr(migration, "_cancel_requested", false)
    monkeypatch.setattr(migration, "_lease_owned", true)
    monkeypatch.setattr(migration, "_item_counts", item_counts)
    monkeypatch.setattr(migration, "_reconcile_resource", reconcile)
    monkeypatch.setattr(migration, "_flexible_asset_type_source_ids", type_ids)
    monkeypatch.setattr(migration, "ITGlueClient", Client)
    monkeypatch.setattr(migration.context, "is_platform_admin", True, raising=False)

    result = await migration.docs_migration_run("run-1")

    assert result["status"] == "completed"
    flexible = [params for endpoint, params in list_params if endpoint == "/flexible_assets"]
    assert flexible == [{
        "include": expected,
        "filter[organization_id]": "1000001",
        "filter[flexible_asset_type_id]": "type-1",
    }]
