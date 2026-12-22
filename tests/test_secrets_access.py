import asyncio
from types import SimpleNamespace

import pytest

from functions import access, catalog, secrets
from modules import assets, docs_access, docs_secrets

KEYRING = (1, {1: b"k" * 32})


def _customer(monkeypatch, module, org="org-a"):
    ctx = SimpleNamespace(org_id=org, user_id="user-1", name="Casey", email="c@example.com", is_platform_admin=False, organization=SimpleNamespace(is_provider=False))
    monkeypatch.setattr(module, "context", ctx)
    monkeypatch.setattr(docs_access, "context", ctx)
    monkeypatch.setattr(docs_access, "_identity", lambda: ("user-1", False))


class _Store:
    def __init__(self, rows):
        self.rows = {key: dict(value) for key, value in rows.items()}
        self.inserts, self.updates = [], []

    async def get(self, table, row_id, **_):
        data = self.rows.get(row_id)
        return SimpleNamespace(id=row_id, data=dict(data)) if data else None

    async def insert(self, table, data, **_):
        self.inserts.append((table, data))

    async def update(self, table, row_id, data, **_):
        self.rows[row_id].update(data)
        self.updates.append((table, row_id, data))


def _password_row(org="org-a", restricted=False, **secret):
    row = {"organization_id": org, "name": "VPN", "restricted": restricted, "source_system": "itglue"}
    row.update(docs_secrets.encrypt_with(KEYRING, org, "docs-passwords", "pw-1", secret or {"password": "s3cret", "notes": "n", "otp_secret": "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"}))
    return row


@pytest.fixture
def keyring(monkeypatch):
    async def load():
        return KEYRING
    monkeypatch.setattr(secrets, "load_keyring", load)


def test_reader_reveals_password_and_otp_with_audit(monkeypatch, keyring, docs_roles):
    docs_roles.members = {"role-admin": set(), "role-editor": set()}
    store = _Store({"pw-1": _password_row()})
    monkeypatch.setattr(secrets, "tables", store)
    _customer(monkeypatch, secrets)
    revealed = asyncio.run(secrets.docs_reveal_secret("pw-1"))
    assert revealed == {"password": "s3cret", "notes": "n", "has_otp": True}
    otp = asyncio.run(secrets.docs_reveal_secret("pw-1", "otp"))
    assert len(otp["otp_code"]) == 6 and 0 < otp["expires_in"] <= 30
    events = [data["event_type"] for table, data in store.inserts if table == "docs-audit-events"]
    assert events == ["secret.revealed", "secret.otp_revealed"]
    assert "s3cret" not in str(store.inserts)


def test_reveal_is_denied_without_password_grant_or_for_restricted_or_foreign_rows(monkeypatch, keyring, docs_roles, docs_grants):
    docs_roles.members = {"role-admin": set(), "role-editor": set()}
    monkeypatch.setattr(secrets, "tables", _Store({"pw-1": _password_row(restricted=True), "pw-2": _password_row(org="org-b")}))
    _customer(monkeypatch, secrets)
    with pytest.raises(secrets.UserError, match="restricted"):
        asyncio.run(secrets.docs_reveal_secret("pw-1"))
    with pytest.raises(secrets.UserError, match="not found"):
        asyncio.run(secrets.docs_reveal_secret("pw-2"))
    docs_grants.type_keys = ["documents"]
    monkeypatch.setattr(secrets, "tables", _Store({"pw-1": _password_row()}))
    with pytest.raises(secrets.UserError, match="does not include"):
        asyncio.run(secrets.docs_reveal_secret("pw-1"))


def test_editor_sets_secret_and_reader_cannot(monkeypatch, keyring, docs_roles, password_journal):
    store = _Store({"pw-1": _password_row()})
    monkeypatch.setattr(secrets, "tables", store)
    _customer(monkeypatch, secrets)
    docs_roles.members = {"role-admin": set(), "role-editor": set()}
    with pytest.raises(secrets.UserError, match="Editor"):
        asyncio.run(secrets.docs_set_password_secret("pw-1", password="new"))
    docs_roles.members = {"role-admin": set(), "role-editor": {"user-1"}}
    result = asyncio.run(secrets.docs_set_password_secret("pw-1", password="new", otp_secret=""))
    assert result == {"password_id": "pw-1", "has_password": True, "has_totp": False}
    assert docs_secrets.decrypt_with(KEYRING, "org-a", "docs-passwords", "pw-1", store.rows["pw-1"]) == {"password": "new", "notes": "n"}
    with pytest.raises(secrets.UserError, match="base32"):
        asyncio.run(secrets.docs_set_password_secret("pw-1", otp_secret="not base32!"))


def test_customer_search_and_index_follow_type_grants(monkeypatch, docs_grants):
    queried = []

    async def query(table, **options):
        queried.append(table)
        return SimpleNamespace(documents=[])

    _customer(monkeypatch, catalog)
    monkeypatch.setattr(catalog, "tables", SimpleNamespace(query=query))
    docs_grants.type_keys = [assets.CONFIGURATION_TYPE_ID]
    asyncio.run(catalog.docs_search_catalog("vpn"))
    assert "docs-passwords" not in queried and "docs-documents" not in queried and assets.ASSETS_TABLE in queried
    assert asyncio.run(catalog.docs_document_index()) == {"organization_id": "org-a", "folders": [], "documents": []}


def test_set_access_replaces_a_principals_types_and_rejects_unknown_types(monkeypatch):
    rows = {}

    class Grants:
        async def query(self, table, where=None, limit=500, offset=0, **_):
            matching = [SimpleNamespace(id=key, data=value) for key, value in rows.items() if value["organization_id"] == where["organization_id"]]
            return SimpleNamespace(documents=matching[offset:offset + limit])

        async def upsert(self, table, row_id, data):
            rows[row_id] = data

        async def delete_document(self, table, row_id, **_):
            rows.pop(row_id)

    provider = SimpleNamespace(org_id="provider", user_id="user-1", is_platform_admin=False, organization=SimpleNamespace(is_provider=True))
    monkeypatch.setattr(access, "context", provider)
    monkeypatch.setattr(docs_access, "context", provider)
    monkeypatch.setattr(access, "tables", Grants())
    asyncio.run(access.docs_set_access("org-a", "user", "u-9", ["passwords", "documents"], "Pat"))
    asyncio.run(access.docs_set_access("org-a", "user", "u-9", ["documents", "flexible-assets:*"], "Pat"))
    assert sorted(value["type_key"] for value in rows.values()) == ["documents", "flexible-assets:*"]
    with pytest.raises(access.UserError, match="Unknown"):
        asyncio.run(access.docs_set_access("org-a", "user", "u-9", ["everything"]))


SEED = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"


def _export_zip(rows):
    import csv as _csv
    import io as _io
    import zipfile as _zip
    text = _io.StringIO()
    writer = _csv.DictWriter(text, fieldnames=["id", "name", "password", "one_time_password", "notes", "otp_secret"])
    writer.writeheader()
    writer.writerows(rows)
    buffer = _io.BytesIO()
    with _zip.ZipFile(buffer, "w") as archive:
        archive.writestr("passwords.csv", "﻿" + text.getvalue())
        archive.writestr("attachments/x/1/photo.jpg", b"jpg")
    buffer.seek(0)
    return _zip.ZipFile(buffer)


def test_export_reader_returns_only_wanted_valid_seeds():
    archive = _export_zip([
        {"id": "1", "otp_secret": "gezd gnbv gy3t qojq"},
        {"id": "2", "otp_secret": SEED},
        {"id": "3", "otp_secret": "not-base32!"},
        {"id": "4", "otp_secret": ""},
    ])
    assert secrets.read_export_otp_seeds(archive, b"pw", {"1", "3", "4"}) == {"1": "GEZDGNBVGY3TQOJQ"}


def test_import_seals_seeds_audits_and_always_deletes_export(monkeypatch, keyring, docs_roles, password_journal):
    _customer(monkeypatch, secrets)
    monkeypatch.setattr(secrets, "caller_is_provider", lambda: True)
    async def admin():
        return None
    monkeypatch.setattr(secrets, "require_docs_admin", admin)
    first = _password_row(password="s3cret", notes="n")
    first.update(source_id="101", itglue_otp_enabled=True, has_totp=False)
    second = dict(first, source_id="102")
    store = _Store({"pw-1": first, "pw-2": second})
    async def query(table, where=None, limit=500, offset=0, **_):
        rows = [SimpleNamespace(id=key, data=dict(value)) for key, value in store.rows.items() if all(value.get(k) == v for k, v in (where or {}).items())]
        return SimpleNamespace(documents=rows[offset:offset + limit])
    store.query = query
    monkeypatch.setattr(secrets, "tables", store)
    async def connection(name, scope=None):
        return SimpleNamespace(entity_id="3119094", config={"api_key": "k"})
    monkeypatch.setattr(secrets, "integrations", SimpleNamespace(get=connection))
    calls = []
    async def source_api(conn, method, path, payload=None):
        calls.append((method, path, payload))
        if method == "POST":
            return {"data": {"id": "77"}}
        if method == "GET":
            return {"data": {"attributes": {"download-url": "https://example.test/x.zip"}}}
        return {}
    monkeypatch.setattr(secrets, "_source_api", source_api)
    reader = SimpleNamespace(close=lambda: None)
    monkeypatch.setattr(secrets, "_open_archive", lambda url, conn: (reader, _export_zip([{"id": "101", "otp_secret": SEED}])))

    result = asyncio.run(secrets.docs_import_otp_seeds("org-a"))

    assert result["candidates"] == 2 and result["imported"] == 1 and result["not_in_export"] == 1
    attrs = calls[0][2]["data"]["attributes"]
    assert attrs["organization-id"] == 3119094 and attrs["zip-password"] and attrs["include-passwords"] is True
    assert calls[-1] == ("DELETE", "/exports/77", None)
    assert store.rows["pw-1"]["has_totp"] is True and store.rows["pw-2"]["has_totp"] is False
    assert docs_secrets.decrypt_with(KEYRING, "org-a", "docs-passwords", "pw-1", store.rows["pw-1"]) == {"password": "s3cret", "notes": "n", "otp_secret": SEED}
    assert [data["event_type"] for table, data in store.inserts] == ["secret.otp_imported"]
    assert SEED not in str(result) + str(store.inserts)


def test_import_deletes_export_when_reading_fails(monkeypatch, keyring, docs_roles):
    _customer(monkeypatch, secrets)
    monkeypatch.setattr(secrets, "caller_is_provider", lambda: True)
    async def admin():
        return None
    monkeypatch.setattr(secrets, "require_docs_admin", admin)
    row = _password_row(password="s3cret")
    row.update(source_id="101", itglue_otp_enabled=True, has_totp=False)
    store = _Store({"pw-1": row})
    async def query(table, where=None, limit=500, offset=0, **_):
        return SimpleNamespace(documents=[SimpleNamespace(id="pw-1", data=dict(store.rows["pw-1"]))] if offset == 0 else [])
    store.query = query
    monkeypatch.setattr(secrets, "tables", store)
    async def connection(name, scope=None):
        return SimpleNamespace(entity_id="1", config={"api_key": "k"})
    monkeypatch.setattr(secrets, "integrations", SimpleNamespace(get=connection))
    calls = []
    async def source_api(conn, method, path, payload=None):
        calls.append(method)
        return {"data": {"id": "9", "attributes": {"download-url": "https://example.test/x.zip"}}}
    monkeypatch.setattr(secrets, "_source_api", source_api)
    def broken(url, conn):
        raise RuntimeError("range read failed")
    monkeypatch.setattr(secrets, "_open_archive", broken)
    with pytest.raises(RuntimeError):
        asyncio.run(secrets.docs_import_otp_seeds("org-a"))
    assert calls[-1] == "DELETE" and store.updates == []


def test_import_requires_provider_admin(monkeypatch, docs_roles):
    _customer(monkeypatch, secrets)
    docs_roles.members = {"role-admin": set(), "role-editor": set()}
    with pytest.raises(secrets.UserError):
        asyncio.run(secrets.docs_import_otp_seeds("org-a"))

def test_secret_audit_records_the_original_caller_under_run_as(monkeypatch, keyring, docs_roles):
    docs_roles.members = {"role-admin": set(), "role-editor": set()}
    store = _Store({"pw-1": _password_row()})
    monkeypatch.setattr(secrets, "tables", store)
    _customer(monkeypatch, secrets)
    ctx = SimpleNamespace(
        org_id="org-a", user_id="run-as-user", original_user_id="user-1",
        original_user_name="Casey Original", original_user_is_platform_admin=False,
        name="Run As Identity", email="runas@example.com",
        is_platform_admin=False, organization=SimpleNamespace(is_provider=False),
    )
    monkeypatch.setattr(secrets, "context", ctx)
    monkeypatch.setattr(docs_access, "context", ctx)

    asyncio.run(secrets.docs_reveal_secret("pw-1"))

    [event] = [data for table, data in store.inserts if table == "docs-audit-events"]
    assert event["actor"] == "user-1"
    assert event["actor_name"] == "Casey Original"
