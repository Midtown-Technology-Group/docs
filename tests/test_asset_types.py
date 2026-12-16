from __future__ import annotations

import asyncio
from types import SimpleNamespace

import pytest

from functions import asset_types
from modules import assets
from modules.migration_core import shared_asset_type_id


def test_copies_collapse_to_one_shared_row_per_source_type() -> None:
    rows = [
        ("copy-a", {"organization_id": "org-a", "source_system": "itglue", "source_id": "9", "name": "Wireless", "fields": ["a"]}),
        ("copy-p", {"organization_id": "provider", "source_system": "itglue", "source_id": "9", "name": "Wireless", "fields": ["p"]}),
        ("copy-b", {"organization_id": "org-b", "source_system": "itglue", "source_id": "10", "name": "Email"}),
        ("native", {"organization_id": "org-a", "source_system": "bifrost", "source_id": "x", "name": "Mine"}),
    ]
    shared, remap = asset_types.plan_type_consolidation(rows, "provider")
    wireless, email = shared_asset_type_id("9"), shared_asset_type_id("10")
    assert set(shared) == {wireless, email}
    # The provider's copy is the template, and shared rows belong to no organization.
    assert shared[wireless]["fields"] == ["p"] and shared[wireless]["organization_id"] is None
    assert remap == {"copy-a": wireless, "copy-p": wireless, "copy-b": email}


def test_rerun_leaves_already_shared_rows_alone() -> None:
    wireless = shared_asset_type_id("9")
    shared, remap = asset_types.plan_type_consolidation([(wireless, {"organization_id": None, "source_system": "itglue", "source_id": "9"})], "provider")
    assert set(shared) == {wireless} and remap == {}


class _Tables:
    def __init__(self, rows: dict[str, dict[str, dict]] | None = None) -> None:
        self.rows = rows or {}
        self.inserts: list[tuple[str, str | None, dict]] = []
        self.updates: list[tuple[str, str, dict]] = []
        self.upserts: list[tuple[str, str, dict]] = []
        self.deletes: list[tuple[str, str]] = []

    async def query(self, table, where=None, after_document_id="", limit=1000, **_):
        rows = list(self.rows.get(table, {}).items())
        if where:
            rows = [(row_id, data) for row_id, data in rows if all(data.get(key) == value for key, value in where.items())]
        if after_document_id:
            rows = rows[[row_id for row_id, _ in rows].index(after_document_id) + 1:]
        return SimpleNamespace(documents=[SimpleNamespace(id=row_id, data=dict(data)) for row_id, data in rows[:limit]])

    async def get(self, table, row_id, **_):
        data = self.rows.get(table, {}).get(row_id)
        return SimpleNamespace(id=row_id, data=dict(data)) if data is not None else None

    async def insert(self, table, data, id=None, **_):
        self.rows.setdefault(table, {})[str(id)] = dict(data)
        self.inserts.append((table, id, dict(data)))
        return SimpleNamespace(id=id, data=dict(data))

    async def update(self, table, row_id, data, **_):
        self.rows[table][row_id].update(data)
        self.updates.append((table, row_id, dict(data)))

    async def upsert(self, table, row_id, data, **_):
        self.rows.setdefault(table, {})[row_id] = dict(data)
        self.upserts.append((table, row_id, dict(data)))

    async def delete_document(self, table, row_id, **_):
        self.rows.setdefault(table, {}).pop(row_id, None)
        self.deletes.append((table, row_id))


def _provider_context() -> SimpleNamespace:
    return SimpleNamespace(
        org_id="provider-org", user_id="run-as-user", original_user_id="admin-1",
        organization=SimpleNamespace(is_provider=True),
    )


def _install_tables(monkeypatch, store: _Tables) -> None:
    monkeypatch.setattr(asset_types, "tables", store)
    monkeypatch.setattr(asset_types.journal, "tables", store)


def _portable_values(**changes) -> dict:
    values = {
        "name": "Firewall",
        "icon": "Shield",
        "active": True,
        "fields": [{
            "key": "deployment_mode", "name": "Deployment mode", "type": "select",
            "required": True, "show_in_list": True, "default_value": "Standalone",
            "options": ["Standalone", "High availability"],
        }],
    }
    values.update(changes)
    return values


def test_create_writes_a_shared_native_type_and_a_minimal_audit_event(monkeypatch) -> None:
    store = _Tables({"docs-flexible-asset-types": {}})
    _install_tables(monkeypatch, store)
    monkeypatch.setattr(asset_types, "context", _provider_context())
    monkeypatch.setattr(asset_types.uuid, "uuid4", lambda: "native-type-1")

    result = asyncio.run(asset_types.docs_manage_asset_type("create", values=_portable_values()))

    assert result == {"type_id": "native-type-1"}
    created = store.rows[asset_types.TYPES_TABLE]["native-type-1"]
    assert {key: value for key, value in created.items() if key != "docs_write_id"} == {
        "organization_id": None, "source_system": "bifrost", "source_id": "native-type-1",
        **_portable_values(),
    }
    audit = store.upserts[-1]
    assert audit[0] == asset_types.AUDIT_TABLE
    assert {key: value for key, value in audit[2].items() if key != "occurred_at"} == {
        "organization_id": "provider-org", "event_type": "asset_type.created",
        "entity_type": "flexible_asset_type", "entity_id": "native-type-1",
        "summary": "asset type created", "actor": "admin-1", "actor_name": None,
        "metadata": {"action": "create", "source_system": "bifrost", "field_count": 1, "active": True},
    }
    assert isinstance(audit[2]["occurred_at"], str)


def test_create_retries_the_pending_audit_without_creating_a_second_type(monkeypatch) -> None:
    store = _Tables({"docs-flexible-asset-types": {}})
    _install_tables(monkeypatch, store)
    monkeypatch.setattr(asset_types, "context", _provider_context())
    original_upsert = store.upsert
    failed_once = False

    async def fail_first_audit(table, row_id, data, **kwargs):
        nonlocal failed_once
        if table == asset_types.AUDIT_TABLE and not failed_once:
            failed_once = True
            raise RuntimeError("audit storage unavailable")
        return await original_upsert(table, row_id, data, **kwargs)

    monkeypatch.setattr(store, "upsert", fail_first_audit)
    with pytest.raises(RuntimeError, match="audit storage unavailable"):
        asyncio.run(asset_types.docs_manage_asset_type("create", values=_portable_values(), request_id="request-1"))

    assert len(store.rows[asset_types.TYPES_TABLE]) == 1
    result = asyncio.run(asset_types.docs_manage_asset_type("create", values=_portable_values(), request_id="request-1"))
    assert result["type_id"] in store.rows[asset_types.TYPES_TABLE]
    assert len(store.rows[asset_types.TYPES_TABLE]) == 1
    assert store.upserts[-1][0] == asset_types.AUDIT_TABLE
    assert not store.rows.get(asset_types.journal.JOURNAL, {})


def test_create_retries_after_the_type_insert_never_commits(monkeypatch) -> None:
    store = _Tables({"docs-flexible-asset-types": {}})
    _install_tables(monkeypatch, store)
    monkeypatch.setattr(asset_types, "context", _provider_context())
    original_insert = store.insert
    failed_once = False

    async def fail_first_type_insert(table, data, id=None, **kwargs):
        nonlocal failed_once
        if table == asset_types.TYPES_TABLE and not failed_once:
            failed_once = True
            raise RuntimeError("type storage unavailable")
        return await original_insert(table, data, id=id, **kwargs)

    monkeypatch.setattr(store, "insert", fail_first_type_insert)
    with pytest.raises(RuntimeError, match="type storage unavailable"):
        asyncio.run(asset_types.docs_manage_asset_type("create", values=_portable_values(), request_id="request-2"))

    assert not store.rows[asset_types.TYPES_TABLE]
    result = asyncio.run(asset_types.docs_manage_asset_type("create", values=_portable_values(), request_id="request-2"))
    assert result["type_id"] in store.rows[asset_types.TYPES_TABLE]
    assert not store.rows.get(asset_types.journal.JOURNAL, {})


def test_update_retry_rejects_a_different_payload_after_the_mutation_commits(monkeypatch) -> None:
    store = _Tables({"docs-flexible-asset-types": {
        "native": {"source_system": "bifrost", "source_id": "native", **_portable_values()},
    }})
    _install_tables(monkeypatch, store)
    monkeypatch.setattr(asset_types, "context", _provider_context())
    original_upsert = store.upsert
    failed_once = False

    async def fail_first_audit(table, row_id, data, **kwargs):
        nonlocal failed_once
        if table == asset_types.AUDIT_TABLE and not failed_once:
            failed_once = True
            raise RuntimeError("audit storage unavailable")
        return await original_upsert(table, row_id, data, **kwargs)

    monkeypatch.setattr(store, "upsert", fail_first_audit)
    with pytest.raises(RuntimeError, match="audit storage unavailable"):
        asyncio.run(asset_types.docs_manage_asset_type("update", "native", {"active": False}))

    with pytest.raises(asset_types.UserError, match="differs from the pending"):
        asyncio.run(asset_types.docs_manage_asset_type("update", "native", {"active": True}))
    assert store.rows[asset_types.TYPES_TABLE]["native"]["active"] is False


def test_create_rejects_a_name_conflict_found_on_a_later_library_page(monkeypatch) -> None:
    store = _Tables({"docs-flexible-asset-types": {
        "first": {"name": "Router", "active": True},
        "later": {"name": " firewall ", "active": False},
    }})
    _install_tables(monkeypatch, store)
    monkeypatch.setattr(asset_types, "context", _provider_context())
    monkeypatch.setattr(asset_types, "_PAGE", 1)

    with pytest.raises(asset_types.UserError, match="already exists"):
        asyncio.run(asset_types.docs_manage_asset_type("create", values=_portable_values()))

    assert not [entry for entry in store.inserts if entry[0] == asset_types.TYPES_TABLE]


def test_update_preserves_mapped_source_identity_and_retained_raw_fields(monkeypatch) -> None:
    raw_password = {"attributes": {"name": "Admin password", "type": "Password", "private": True}}
    store = _Tables({"docs-flexible-asset-types": {
        "mapped": {"organization_id": None, "source_system": "itglue", "source_id": "42", "name": "Firewall", "active": True, "fields": [raw_password]},
    }})
    _install_tables(monkeypatch, store)
    monkeypatch.setattr(asset_types, "context", _provider_context())

    result = asyncio.run(asset_types.docs_manage_asset_type("update", "mapped", _portable_values(fields=[raw_password])))

    assert result == {"type_id": "mapped"}
    row = store.rows[asset_types.TYPES_TABLE]["mapped"]
    assert row["source_system"] == "itglue" and row["source_id"] == "42"
    assert row["fields"] == [raw_password]
    assert store.upserts[-1][2]["event_type"] == "asset_type.updated"
    assert store.upserts[-1][2]["metadata"]["source_system"] == "itglue"


def test_delete_requires_an_unreferenced_type_and_audits_the_removal(monkeypatch) -> None:
    store = _Tables({
        "docs-flexible-asset-types": {"native": {"source_system": "bifrost", "source_id": "native", "name": "Firewall", "fields": []}},
        assets.ASSETS_TABLE: {"asset-1": {"flexible_asset_type_id": "native", "asset_kind": "flexible-assets"}},
    })
    _install_tables(monkeypatch, store)
    monkeypatch.setattr(asset_types, "context", _provider_context())

    with pytest.raises(asset_types.UserError, match="has assets"):
        asyncio.run(asset_types.docs_manage_asset_type("delete", "native"))
    assert "native" in store.rows[asset_types.TYPES_TABLE]

    store.rows[asset_types.ASSETS_TABLE] = {}
    assert asyncio.run(asset_types.docs_manage_asset_type("delete", "native")) == {"type_id": "native"}
    assert "native" not in store.rows[asset_types.TYPES_TABLE]
    assert store.upserts[-1][2]["event_type"] == "asset_type.deleted"


@pytest.mark.parametrize("values", [
    _portable_values(fields=[{**_portable_values()["fields"][0], "unexpected": True}]),
    _portable_values(fields=[{**_portable_values()["fields"][0], "options": ["Standalone", "standalone"]}]),
    _portable_values(fields=[{**_portable_values()["fields"][0], "default_value": "Unsupported"}]),
])
def test_import_rejects_nonportable_or_invalid_field_definitions(monkeypatch, values) -> None:
    store = _Tables({"docs-flexible-asset-types": {}})
    _install_tables(monkeypatch, store)
    monkeypatch.setattr(asset_types, "context", _provider_context())

    with pytest.raises(asset_types.UserError):
        asyncio.run(asset_types.docs_manage_asset_type("import", values=values))

    assert not [entry for entry in store.inserts if entry[0] == asset_types.TYPES_TABLE]


def test_relationship_definition_requires_one_target_and_keeps_local_ids_out_of_imports():
    values = _portable_values()
    field = values["fields"][0]
    field.update(type="relationship", default_value=None, options=["locations"])
    assert asset_types._portable_values(values, importing=True)["fields"] == [field]
    field["options"] = ["flexible-assets:router"]
    assert asset_types._portable_values(values)["fields"] == [field]
    with pytest.raises(asset_types.UserError):
        asset_types._portable_values(values, importing=True)
    for invalid in [[], ["locations", "documents"], ["unknown"]]:
        field["options"] = invalid
        with pytest.raises(asset_types.UserError):
            asset_types._portable_values(values)
