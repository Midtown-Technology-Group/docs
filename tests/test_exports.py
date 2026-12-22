import asyncio
import csv
import io
import json
import zipfile
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest

from functions import exports
from modules import assets, docs_access, docs_secrets

KEYRING = (1, {1: b"k" * 32})


class FakeTables:
    def __init__(self, rows=None, missing=()):
        self.rows = {table: {key: dict(value) for key, value in items.items()} for table, items in (rows or {}).items()}
        self.missing = set(missing)
        self.inserts = []

    def _matches(self, data, where):
        for key, expected in (where or {}).items():
            if data.get(key) != expected:
                return False
        return True

    async def query(self, table, where=None, after_document_id=None, limit=100, order_by=None, order_dir="asc", **_):
        if table in self.missing:
            raise RuntimeError("table not found")
        items = sorted(self.rows.get(table, {}).items())
        if order_by:
            items.sort(key=lambda item: str(item[1].get(order_by) or ""), reverse=order_dir == "desc")
        if after_document_id:
            items = [item for item in items if item[0] > after_document_id]
        items = [item for item in items if self._matches(item[1], where)]
        return SimpleNamespace(documents=[SimpleNamespace(id=key, data=dict(value)) for key, value in items[:limit]])

    async def get(self, table, row_id, **_):
        data = self.rows.get(table, {}).get(row_id)
        return SimpleNamespace(id=row_id, data=dict(data)) if data is not None else None

    async def insert(self, table, data, id=None, **_):
        self.inserts.append((table, dict(data)))
        self.rows.setdefault(table, {})[id or f"auto-{len(self.inserts)}"] = dict(data)

    async def upsert(self, table, row_id, data, **_):
        self.rows.setdefault(table, {})[row_id] = json.loads(json.dumps(data))

    async def update(self, table, row_id, data, **_):
        self.rows[table][row_id].update(json.loads(json.dumps(data)))

    async def delete_document(self, table, row_id, **_):
        self.rows[table].pop(row_id, None)

    def audit(self, event_type=None):
        return [data for table, data in self.inserts if table == "docs-audit-events" and (event_type is None or data["event_type"] == event_type)]


class FakeFiles:
    def __init__(self, stored=None):
        self.stored = dict(stored or {})

    async def write(self, path, content, location="workspace", scope=None, **_):
        self.stored[(location, path)] = content.encode()

    async def write_bytes(self, path, content, location="workspace", scope=None, **_):
        self.stored[(location, path)] = bytes(content)

    async def read(self, path, location="workspace", scope=None, **_):
        return self.stored[(location, path)].decode()

    async def read_bytes(self, path, location="workspace", scope=None, **_):
        return self.stored[(location, path)]

    async def delete(self, path, location="workspace", scope=None, **_):
        self.stored.pop((location, path), None)

    async def get_signed_url(self, path, method="PUT", location="uploads", scope=None, **_):
        return {"url": f"https://files.example/{location}/{path}?sig=1"}


class FakeWorkflows:
    def __init__(self):
        self.calls = []

    async def execute(self, ref, input_data=None, **_):
        self.calls.append((ref, input_data))
        return f"exec-{len(self.calls)}"

    async def get(self, execution_id):
        return SimpleNamespace(status="running")


class FakeDirectory:
    async def list(self):
        return [SimpleNamespace(id="org-a", name="Alpha Co", is_active=True), SimpleNamespace(id="org-b", name="Beta LLC", is_active=True), SimpleNamespace(id="org-z", name="Gone", is_active=False)]


def _seed():
    password = {"organization_id": "org-a", "name": "VPN admin", "username": "admin", "restricted": False, "has_password": True}
    password.update(docs_secrets.encrypt_with(KEYRING, "org-a", "docs-passwords", "pw-1", {"password": "hunter2", "notes": "secret note"}))
    return {
        "docs-documents": {
            "doc-1": {"organization_id": "org-a", "name": "Onboarding", "folder_id": "f-1", "version_label": "2.4", "content": '<p>Hello <img src="bifrost-attachment:att-1"></p>', "restricted": False, "raw": {"leak": "x"}},
            "doc-2": {"organization_id": "org-b", "name": "=SUM(A1)", "content": "<h1>Beta</h1>", "restricted": True},
        },
        "docs-document-folders": {"f-1": {"organization_id": "org-a", "name": "Procedures", "restricted": False}},
        "docs-assets": {"cfg-1": {"organization_id": "org-a", "name": "FW01", "traits": {"hostname": "fw01", "interfaces": [{"ip": "10.0.0.1"}]}, "flexible_asset_type_id": assets.CONFIGURATION_TYPE_ID}},
        "docs-locations": {"loc-1": {"organization_id": "org-b", "name": "HQ", "city": "Austin"}},
        "docs-passwords": {"pw-1": password},
        "docs-attachments": {
            "att-1": {"organization_id": "org-a", "parent_type": "documents", "parent_id": "doc-1", "file_name": "diagram.png", "size_bytes": 4, "storage_location": "docs-content", "storage_path": "org-a/bifrost/documents/doc-1/att-1/diagram.png", "restricted": False},
            "att-2": {"organization_id": "org-a", "parent_type": "documents", "parent_id": "doc-1", "file_name": "huge.iso", "size_bytes": exports.MAX_FILE_BYTES + 1, "storage_location": "docs-attachments", "storage_path": "org-a/huge.iso", "restricted": False},
        },
    }


@pytest.fixture
def env(monkeypatch):
    store = FakeTables(_seed())
    storage = FakeFiles({("docs-content", "org-a/bifrost/documents/doc-1/att-1/diagram.png"): b"\x89PNG"})
    runner = FakeWorkflows()
    monkeypatch.setattr(exports, "tables", store)
    monkeypatch.setattr(exports, "files", storage)
    monkeypatch.setattr(exports, "workflows", runner)
    monkeypatch.setattr(exports, "organizations", FakeDirectory())

    async def load():
        return KEYRING
    monkeypatch.setattr(exports, "load_keyring", load)
    _caller(monkeypatch, org="provider", provider=True)
    return SimpleNamespace(tables=store, files=storage, workflows=runner)


def _caller(monkeypatch, org="provider", provider=False, platform_admin=False, user="user-1"):
    ctx = SimpleNamespace(org_id=org, user_id=user, name="Pat", email="pat@example.com", is_platform_admin=platform_admin, organization=SimpleNamespace(is_provider=provider, name=f"{org} name"), execution_id=None)
    monkeypatch.setattr(exports, "context", ctx)
    monkeypatch.setattr(docs_access, "context", ctx)
    monkeypatch.setattr(docs_access, "_identity", lambda: (user, platform_admin))


def _run_to_completion(env, export_id):
    for _ in range(20):
        ref, payload = env.workflows.calls[-1]
        assert ref == exports.STEP_REF
        result = asyncio.run(exports.docs_export_step(**payload))
        if result["status"] != "running":
            return result
    raise AssertionError("export did not finish")


def _zip(env, export_id):
    data = env.tables.rows["docs-exports"][export_id]
    return zipfile.ZipFile(io.BytesIO(env.files.stored[(exports.EXPORT_LOCATION, data["file_path"])]))


def _csv(archive, name):
    return list(csv.DictReader(io.StringIO(archive.read(name).decode())))


def test_provider_exports_several_organizations_into_one_zip(env):
    started = asyncio.run(exports.docs_export_start(["org-a", "org-b", "org-a"]))
    assert started["status"] == "queued" and started["organization_ids"] == ["org-a", "org-b"]
    assert "state" not in started and "plan" not in started
    assert _run_to_completion(env, started["id"])["status"] == "completed"

    archive = _zip(env, started["id"])
    names = set(archive.namelist())
    assert {"manifest.json", "Alpha-Co/documents.csv", "Beta-LLC/documents.csv", "Alpha-Co/passwords.csv", "Beta-LLC/locations.csv"} <= names
    manifest = json.loads(archive.read("manifest.json"))
    assert [org["id"] for org in manifest["organizations"]] == ["org-a", "org-b"]
    assert manifest["secrets_included"] is False
    assert manifest["organizations"][0]["counts"]["documents"] == 1

    documents = _csv(archive, "Alpha-Co/documents.csv")
    assert documents[0]["name"] == "Onboarding" and documents[0]["content"].startswith("<p>Hello")
    assert documents[0]["version_label"] == "2.4"
    assert "raw" not in documents[0]
    beta_documents = _csv(archive, "Beta-LLC/documents.csv")
    assert beta_documents[0]["name"] == "'=SUM(A1)"  # spreadsheet formulas are neutralized
    flexible_assets = _csv(archive, "Alpha-Co/flexible_assets.csv")
    assert json.loads(flexible_assets[0]["traits"])["interfaces"] == [{"ip": "10.0.0.1"}]

    attachments = {row["id"]: row for row in _csv(archive, "Alpha-Co/attachments.csv")}
    assert attachments["att-1"]["included_in_export"] == "true"
    assert archive.read(attachments["att-1"]["export_path"]) == b"\x89PNG"
    assert attachments["att-2"]["included_in_export"] == "false" and attachments["att-2"]["export_path"] == ""
    assert manifest["files"]["included"] == 1 and manifest["files"]["listed_only"] == 1

    # Staging parts are removed once the zip is written.
    assert not [key for key in env.files.stored if "/parts/" in key[1]]
    requested = env.tables.audit("export.requested")
    assert sorted(event["organization_id"] for event in requested) == ["org-a", "org-b"]
    assert len(env.tables.audit("export.completed")) == 2


def test_passwords_are_metadata_only_by_default(env):
    started = asyncio.run(exports.docs_export_start(["org-a"], ["passwords"]))
    _run_to_completion(env, started["id"])
    archive = _zip(env, started["id"])
    text = b"".join(archive.read(name) for name in archive.namelist()).decode(errors="ignore")
    assert "hunter2" not in text and "secret note" not in text and "secret_ciphertext" not in text
    rows = _csv(archive, "Alpha-Co/passwords.csv")
    assert rows[0]["name"] == "VPN admin" and rows[0]["has_password"] == "true"
    assert "password" not in rows[0]
    assert set(archive.namelist()) == {"manifest.json", "Alpha-Co/passwords.csv"}


def test_password_values_follow_the_passwords_grant(env, monkeypatch, docs_grants):
    # A customer Docs Administrator with the Passwords grant may export their own values.
    _caller(monkeypatch, org="org-a")
    started = asyncio.run(exports.docs_export_start(["org-a"], ["passwords"], include_passwords=True))
    _run_to_completion(env, started["id"])
    rows = _csv(_zip(env, started["id"]), "org-a-name/passwords.csv")
    assert rows[0]["password"] == "hunter2" and rows[0]["password_notes"] == "secret note"
    assert [event["organization_id"] for event in env.tables.audit("export.secrets_included")] == ["org-a"]
    assert "hunter2" not in json.dumps(env.tables.inserts)
    assert asyncio.run(exports.docs_export_download(started["id"]))["url"].startswith("https://")

    # Without the grant they can neither start one nor download the earlier one.
    docs_grants.type_keys = ["documents"]
    with pytest.raises(exports.UserError, match="does not include passwords"):
        asyncio.run(exports.docs_export_start(["org-a"], ["passwords"], include_passwords=True))
    with pytest.raises(exports.UserError, match="does not include passwords"):
        asyncio.run(exports.docs_export_download(started["id"]))


def test_provider_admin_exports_password_values_for_any_organization(env, monkeypatch):
    _caller(monkeypatch, org="provider", provider=True)
    started = asyncio.run(exports.docs_export_start(["org-a"], ["passwords"], include_passwords=True))
    _run_to_completion(env, started["id"])
    assert _csv(_zip(env, started["id"]), "Alpha-Co/passwords.csv")[0]["password"] == "hunter2"
    assert asyncio.run(exports.docs_export_download(started["id"]))["url"].startswith("https://")


def test_customer_admin_exports_only_their_own_organization(env, monkeypatch):
    _caller(monkeypatch, org="org-a")
    with pytest.raises(exports.UserError, match="only your own organization"):
        asyncio.run(exports.docs_export_start(["org-a", "org-b"]))
    with pytest.raises(exports.UserError, match="only your own organization"):
        asyncio.run(exports.docs_export_start(["org-b"]))
    started = asyncio.run(exports.docs_export_start(["org-a"], ["documents"]))
    _run_to_completion(env, started["id"])
    assert asyncio.run(exports.docs_export_download(started["id"]))["url"].startswith("https://")
    [event] = env.tables.audit("export.download_link_issued")
    assert event["organization_id"] == "org-a"
    assert event["metadata"] == {"secrets_included": False}
    assert not env.tables.audit("export.downloaded")


def test_non_admins_cannot_export_list_or_download(env, monkeypatch, docs_roles):
    started = asyncio.run(exports.docs_export_start(["org-a"], ["documents"]))
    docs_roles.members = {"role-admin": set(), "role-editor": {"user-1"}}
    with pytest.raises(exports.UserError, match="Administrator"):
        asyncio.run(exports.docs_export_start(["org-a"]))
    with pytest.raises(exports.UserError, match="Administrator"):
        asyncio.run(exports.docs_export_list())
    with pytest.raises(exports.UserError, match="Administrator"):
        asyncio.run(exports.docs_export_download(started["id"]))


def test_customers_see_and_download_only_their_organization_exports(env, monkeypatch):
    provider_export = asyncio.run(exports.docs_export_start(["org-a", "org-b"], ["documents"]))
    _run_to_completion(env, provider_export["id"])
    _caller(monkeypatch, org="org-a")
    own = asyncio.run(exports.docs_export_start(["org-a"], ["documents"]))
    listed = asyncio.run(exports.docs_export_list())
    assert [item["id"] for item in listed["exports"]] == [own["id"]]
    assert listed["can_include_passwords"] is True
    with pytest.raises(exports.UserError, match="not found"):
        asyncio.run(exports.docs_export_download(provider_export["id"]))
    with pytest.raises(exports.UserError, match="not found"):
        asyncio.run(exports.docs_export_delete(provider_export["id"]))


def test_customer_type_grants_limit_exported_kinds(env, monkeypatch, docs_grants):
    docs_grants.type_keys = ["documents"]
    _caller(monkeypatch, org="org-a")
    started = asyncio.run(exports.docs_export_start(["org-a"]))
    _run_to_completion(env, started["id"])
    archive = _zip(env, started["id"])
    names = set(archive.namelist())
    assert {"org-a-name/documents.csv", "org-a-name/document_folders.csv", "org-a-name/attachments.csv"} <= names
    assert not {"org-a-name/passwords.csv", "org-a-name/configurations.csv", "org-a-name/flexible_assets.csv"} & names


def test_restricted_rows_follow_the_docs_admin_rule():
    org = {"id": "org-a", "kinds": ["documents"], "asset_type_ids": None, "allowed_types": None}
    restricted = {"organization_id": "org-a", "restricted": True}
    assert exports._row_visible("documents", restricted, org, include_restricted=True)
    assert not exports._row_visible("documents", restricted, org, include_restricted=False)
    assert not exports._row_visible("documents", {"organization_id": "org-b", "restricted": False}, org, include_restricted=True)
    attachment = {"organization_id": "org-a", "parent_type": "configurations", "restricted": False}
    assert not exports._row_visible("attachments", attachment, {**org, "allowed_types": ["documents"]}, include_restricted=True)


def test_export_resumes_across_bounded_steps(env, monkeypatch):
    monkeypatch.setattr(exports, "STEP_BUDGET_SECONDS", 0)
    started = asyncio.run(exports.docs_export_start(["org-a"], ["documents", "locations"]))
    first = env.workflows.calls[-1][1]
    assert asyncio.run(exports.docs_export_step(**first))["status"] == "running"
    assert env.workflows.calls[-1][1]["generation"] != first["generation"]
    # A stale or replayed step cannot touch newer progress.
    assert asyncio.run(exports.docs_export_step(**first))["status"] == "superseded"
    monkeypatch.setattr(exports, "STEP_BUDGET_SECONDS", 240)
    assert _run_to_completion(env, started["id"])["status"] == "completed"


def test_missing_optional_tables_are_skipped(env):
    env.tables.missing = {"docs-domains", "docs-ssl-certificates"}
    started = asyncio.run(exports.docs_export_start(["org-a"], ["documents", "domains", "ssl_certificates"]))
    _run_to_completion(env, started["id"])
    archive = _zip(env, started["id"])
    assert "Alpha-Co/domains.csv" not in archive.namelist()
    manifest = json.loads(archive.read("manifest.json"))
    assert manifest["organizations"][0]["unavailable_kinds"] == ["domains", "ssl_certificates"]


def test_failed_step_records_error_and_can_resume(env, monkeypatch):
    started = asyncio.run(exports.docs_export_start(["org-a"], ["documents"]))
    original = env.files.write

    async def broken(*args, **kwargs):
        raise RuntimeError("storage down: token=abc")
    env.files.write = broken
    payload = env.workflows.calls[-1][1]
    assert asyncio.run(exports.docs_export_step(**payload))["status"] == "failed"
    row = env.tables.rows["docs-exports"][started["id"]]
    assert row["status"] == "failed" and "token" not in row["error"]
    env.files.write = original
    asyncio.run(exports.docs_export_resume(started["id"]))
    assert _run_to_completion(env, started["id"])["status"] == "completed"


def test_input_validation():
    with pytest.raises(exports.UserError):
        exports.normalize_organization_ids([])
    with pytest.raises(exports.UserError, match="Unknown export kinds"):
        exports.normalize_kinds(["documents", "secrets"])
    assert exports.normalize_kinds(None) == list(exports.KIND_ORDER)
    assert exports.csv_cell("+1 555") == "'+1 555" and exports.csv_cell(True) == "true" and exports.csv_cell(None) == ""


def test_unified_asset_exports_deduplicate_legacy_requests_and_check_file_types():
    assert exports.normalize_kinds(["configurations", "flexible_assets"]) == ["flexible_assets"]
    assert exports.normalize_kinds(["configurations"]) == ["configurations"]
    org = {"id": "org-a", "asset_type_ids": ["type-a"]}
    row = {"organization_id": "org-a", "parent_type": "flexible_assets", "restricted": False}
    assert not exports._row_visible("attachments", row, org, False)
    assert not exports._row_visible("attachments", {**row, "flexible_asset_type_id": "type-b"}, org, False)
    assert exports._row_visible("attachments", {**row, "flexible_asset_type_id": "type-a"}, org, False)

def test_unremoved_export_parts_stay_tracked_for_expiry_cleanup(env, monkeypatch):
    attempts: dict[str, int] = {}
    original_delete = env.files.delete

    async def flaky_delete(path, **kwargs):
        attempts[path] = attempts.get(path, 0) + 1
        if "/parts/" in path and attempts[path] <= 3:
            raise RuntimeError("storage unavailable")
        await original_delete(path, **kwargs)

    monkeypatch.setattr(env.files, "delete", flaky_delete)
    started = asyncio.run(exports.docs_export_start(["org-a"], ["documents"], retention_days=1))
    assert _run_to_completion(env, started["id"])["status"] == "completed"

    row = env.tables.rows["docs-exports"][started["id"]]
    remaining = row["state"]["parts"]
    finished = row["file_path"]
    assert remaining and all("/parts/" in part["path"] for part in remaining)
    assert all((exports.EXPORT_LOCATION, part["path"]) in env.files.stored for part in remaining)

    row["expires_at"] = (datetime.now(timezone.utc) - timedelta(seconds=1)).isoformat()
    for _ in range(2):
        result = asyncio.run(exports.docs_exports_purge_expired())
        assert result["purged"] == 0
        assert result["failed"] == 1
        assert result["failed_ids"] == [started["id"]]
        assert row["status"] == "cancelled"
        assert row["state"]["parts"] == remaining
        assert row["file_path"] is None
        assert all((exports.EXPORT_LOCATION, part["path"]) in env.files.stored for part in remaining)
        assert not env.tables.audit("export.expired")

    result = asyncio.run(exports.docs_exports_purge_expired())
    assert result["purged"] == 1
    assert result["failed"] == 0 and result["failed_ids"] == []
    assert started["id"] not in env.tables.rows["docs-exports"]
    assert all((exports.EXPORT_LOCATION, part["path"]) not in env.files.stored for part in remaining)
    assert (exports.EXPORT_LOCATION, finished) not in env.files.stored
    assert attempts[finished] == 1
    assert len(env.tables.audit("export.expired")) == 1


def test_manual_export_delete_keeps_unremoved_final_file_for_retry(env, monkeypatch):
    started = asyncio.run(exports.docs_export_start(["org-a"], ["documents"]))
    assert _run_to_completion(env, started["id"])["status"] == "completed"
    row = env.tables.rows["docs-exports"][started["id"]]
    path = row["file_path"]
    original_delete = env.files.delete

    async def unavailable(path, **kwargs):
        raise RuntimeError("storage unavailable")

    monkeypatch.setattr(env.files, "delete", unavailable)
    with pytest.raises(exports.UserError, match="Some files could not be deleted"):
        asyncio.run(exports.docs_export_delete(started["id"]))
    assert row["status"] == "cancelled"
    assert row["file_path"] == path
    assert "could not be deleted" in asyncio.run(exports.docs_export_list())["exports"][0]["error"]
    assert (exports.EXPORT_LOCATION, path) in env.files.stored
    assert not env.tables.audit("export.deleted")
    with pytest.raises(exports.UserError, match="not ready to download"):
        asyncio.run(exports.docs_export_download(started["id"]))

    monkeypatch.setattr(env.files, "delete", original_delete)
    assert asyncio.run(exports.docs_export_delete(started["id"]))["deleted"] is True
    assert started["id"] not in env.tables.rows["docs-exports"]
    assert (exports.EXPORT_LOCATION, path) not in env.files.stored
    assert len(env.tables.audit("export.deleted")) == 1
