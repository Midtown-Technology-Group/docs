from __future__ import annotations

import asyncio
from types import SimpleNamespace

import pytest

from bifrost import UserError
from modules import asset_traits, docs_access


class FakeTables:
    def __init__(self, types: dict[str, dict]):
        self.types = types

    async def get(self, table: str, row_id: str, **_):
        assert table == asset_traits.TYPES_TABLE
        data = self.types.get(row_id)
        return SimpleNamespace(id=row_id, data=dict(data)) if data is not None else None


def _type(*, active: bool = True, fields: list[dict] | None = None) -> dict:
    return {
        "name": "Network device",
        "active": active,
        "fields": fields if fields is not None else [
            {"key": "hostname", "name": "Hostname", "type": "text", "required": True},
            {"key": "priority", "name": "Priority", "type": "dropdown", "options": ["low", {"value": "high", "label": "High"}]},
            {"key": "enabled", "name": "Enabled", "type": "boolean"},
            {"key": "port", "name": "Port", "type": "number"},
            {"key": "labels", "name": "Labels", "type": "tags"},
            {"key": "attachment", "name": "Attachment", "type": "upload"},
            {"key": "admin_password", "name": "Admin password", "type": "password"},
            {"key": "mfa", "name": "MFA", "type": "totp"},
            {"name": "Credentials", "type": "header"},
            {"key": "legacy_field", "name": "Legacy", "type": "unsupported"},
        ],
    }


def _install(monkeypatch, types: dict[str, dict] | None = None) -> list[tuple[str, str, str | None]]:
    monkeypatch.setattr(asset_traits, "tables", FakeTables(types or {"type-1": _type()}))
    calls: list[tuple[str, str, str | None]] = []

    async def require_type(organization_id: str, type_key: str, asset_type_id: str | None = None) -> None:
        calls.append((organization_id, type_key, asset_type_id))

    monkeypatch.setattr(docs_access, "require_type", require_type)
    return calls


def test_validate_create_requires_an_active_granted_type_and_normalizes_ui_values(monkeypatch) -> None:
    calls = _install(monkeypatch)

    cleaned = asyncio.run(asset_traits.validate_asset("org-a", {}, {
        "name": "Edge router",
        "flexible_asset_type_id": "type-1",
        "traits": {"hostname": " edge-01 ", "priority": "high", "enabled": True, "port": "443", "labels": "edge, core"},
    }))

    assert calls == [("org-a", "flexible-assets", "type-1")]
    assert cleaned == {
        "name": "Edge router",
        "flexible_asset_type_id": "type-1",
        "traits": {"hostname": " edge-01 ", "priority": "high", "enabled": True, "port": "443", "labels": "edge, core"},
    }


@pytest.mark.parametrize("type_data, changes, message", [
    ({}, {}, "Asset type is required"),
    ({}, {"flexible_asset_type_id": "missing", "traits": {}}, "Asset type not found"),
    ({}, {"flexible_asset_type_id": "type-1", "traits": {}}, "Hostname is required"),
])
def test_validate_create_rejects_missing_type_or_required_value(monkeypatch, type_data, changes, message) -> None:
    _install(monkeypatch)
    with pytest.raises(UserError, match=message):
        asyncio.run(asset_traits.validate_asset("org-a", type_data, changes))


def test_validate_create_rejects_inactive_type(monkeypatch) -> None:
    _install(monkeypatch, {"type-1": _type(active=False)})
    with pytest.raises(UserError, match="not active"):
        asyncio.run(asset_traits.validate_asset("org-a", {}, {
            "flexible_asset_type_id": "type-1", "traits": {"hostname": "edge-01"},
        }))


def test_validate_update_preserves_omitted_and_unchanged_opaque_traits(monkeypatch) -> None:
    _install(monkeypatch)
    existing = {
        "flexible_asset_type_id": "type-1",
        "traits": {
            "hostname": "old-name",
            "labels": {"type": "Configurations", "values": [{"id": "cfg-1", "name": "Core switch"}]},
            "attachment": {"id": "file-1"},
            "admin_password": "[REDACTED]",
            "legacy_field": {"kept": True},
        },
    }

    cleaned = asyncio.run(asset_traits.validate_asset("org-a", existing, {
        "name": "Renamed router",
        "traits": {"hostname": "new-name", "labels": existing["traits"]["labels"], "attachment": existing["traits"]["attachment"],
                   "legacy_field": existing["traits"]["legacy_field"]},
    }))

    assert cleaned["name"] == "Renamed router"
    assert cleaned["traits"] == {**existing["traits"], "hostname": "new-name"}


@pytest.mark.parametrize("traits, message", [
    ({"priority": "urgent"}, "must be one of the configured options"),
    ({"enabled": "yes"}, "Enabled must be a checkbox"),
    ({"port": "not-a-number"}, "Port must be a number"),
    ({"hostname": {"unexpected": "object"}}, "Hostname must be a scalar"),
    ({"labels": ["new"]}, "Labels must be a scalar"),
    ({"admin_password": "new-secret"}, "protected"),
    ({"legacy_field": "changed"}, "not editable"),
    ({"outside_schema": "new"}, "not defined"),
])
def test_validate_update_rejects_invalid_or_unsafe_trait_changes(monkeypatch, traits, message) -> None:
    _install(monkeypatch)
    existing = {"flexible_asset_type_id": "type-1", "traits": {"hostname": "edge-01", "legacy_field": "unchanged"}}
    with pytest.raises(UserError, match=message):
        asyncio.run(asset_traits.validate_asset("org-a", existing, {"traits": traits}))


def test_validate_update_rejects_asset_type_change(monkeypatch) -> None:
    _install(monkeypatch)
    existing = {"flexible_asset_type_id": "type-1", "traits": {"hostname": "edge-01"}}
    with pytest.raises(UserError, match="Asset type cannot be changed"):
        asyncio.run(asset_traits.validate_asset("org-a", existing, {
            "flexible_asset_type_id": "type-2", "traits": {"hostname": "edge-01"},
        }))


def test_public_traits_keeps_only_schema_declared_non_protected_values(monkeypatch) -> None:
    _install(monkeypatch)
    values = asyncio.run(asset_traits.public_traits("type-1", {
        "hostname": "edge-01",
        "labels": {"type": "Configurations", "values": [{"id": "cfg-1", "name": "Core switch"}]},
        "attachment": {"id": "file-1"},
        "admin_password": "[REDACTED]",
        "legacy_field": "unknown source field",
        "outside_schema": "could be a secret",
    }))

    assert values == {
        "hostname": "edge-01",
        "labels": {"type": "Configurations", "values": [{"id": "cfg-1", "name": "Core switch"}]},
        "attachment": {"id": "file-1"},
    }


def test_relationship_field_checks_type_scope_and_visibility(monkeypatch):
    from modules import record_references

    field = {"type": "relationship", "options": ["flexible-assets:router"], "name": "Gateway",
             "key": "gateway", "required": True}
    calls = _install(monkeypatch, {"type-1": _type(fields=[field])})
    target = {"organization_id": "org-a", "flexible_asset_type_id": "router", "restricted": False}

    async def get(table, row_id, scope):
        assert (table, row_id, scope) == ("docs-assets", "id-1", "org-a")
        return SimpleNamespace(data=target)

    monkeypatch.setattr(record_references, "tables", SimpleNamespace(get=get))
    existing = {"flexible_asset_type_id": "type-1"}

    def save(value):
        return asyncio.run(asset_traits.validate_asset("org-a", existing, {"traits": {"gateway": value}}))

    value = "flexible-assets:id-1"
    assert save(value)["traits"]["gateway"] == value
    assert calls[-1] == ("org-a", "flexible-assets", "router")
    for invalid in ["locations:id-1", "bad", None]:
        with pytest.raises(UserError):
            save(invalid)
    for key, bad in [("organization_id", "org-b"), ("flexible_asset_type_id", "other"), ("archived", True)]:
        with monkeypatch.context() as patch:
            patch.setitem(target, key, bad)
            with pytest.raises(UserError):
                save(value)


def test_chips_preserve_existing_inaccessible_links_but_validate_additions(monkeypatch):
    from modules import record_references

    seen = []

    async def validate(org, value):
        seen.append((org, value))

    monkeypatch.setattr(record_references, "validate_reference", validate)
    old = '<span data-docs-record="documents:old">Linked record</span>'
    new = '<span data-docs-record="locations:new">Linked record</span>'
    asyncio.run(record_references.validate_document_references("org-a", old + new + new, old))
    assert seen == [("org-a", "locations:new")]
    with pytest.raises(UserError):
        asyncio.run(record_references.validate_document_references("org-a", old, document_id="old"))


def test_legacy_location_references_require_grants_even_without_restriction_column(monkeypatch):
    from modules import record_references

    async def get(table, row_id, scope):
        return SimpleNamespace(data={"organization_id": scope})

    monkeypatch.setattr(record_references, "tables", SimpleNamespace(get=get))
    calls = _install(monkeypatch)
    asyncio.run(record_references.validate_reference("org-a", "locations:site"))
    assert calls == [("org-a", "locations", None)]

    async def deny(*args):
        raise UserError("Denied")

    monkeypatch.setattr(docs_access, "require_type", deny)
    with pytest.raises(UserError, match="available record"):
        asyncio.run(record_references.validate_reference("org-a", "locations:site"))


@pytest.mark.parametrize("kind", ["richtext", "textbox"])
def test_formatted_traits_validate_new_chips_and_required_content(monkeypatch, kind):
    from modules import record_references

    field = {"type": kind, "name": "Guide", "key": "guide", "required": True}
    _install(monkeypatch, {"type-1": _type(fields=[field])})
    old = '<span data-docs-record="documents:old">Linked record</span>'
    existing = {"flexible_asset_type_id": "type-1", "traits": {"guide": old}}

    async def deny(org, value):
        assert (org, value) == ("org-a", "locations:new")
        raise UserError("Unavailable")

    monkeypatch.setattr(record_references, "validate_reference", deny)

    def save(value):
        return asyncio.run(asset_traits.validate_asset("org-a", existing, {"traits": {"guide": value}}))

    assert save(f"<p>{old}</p>")["traits"]["guide"] == f"<p>{old}</p>"
    with pytest.raises(UserError, match="Unavailable"):
        save(old + '<span data-docs-record="locations:new">Linked record</span>')
    for empty in (None, "<p><br></p>", "<p>&nbsp;</p>"):
        with pytest.raises(UserError, match="required"):
            save(empty)
