from types import SimpleNamespace

import pytest

from functions import migration, secrets
from modules import docs_secrets
from modules.migration_core import stable_id

ORG = "org-a"
SOURCE_ID = "7"
ROW_ID = stable_id(ORG, "passwords", SOURCE_ID)
TABLE = "docs-passwords"
KEYRING = (1, {1: b"k" * 32})
SEED = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"


@pytest.mark.asyncio
@pytest.mark.parametrize("path", ["delta", "forced-backfill"])
@pytest.mark.parametrize("scenario", ["omitted", "explicit-clear", "supplied", "missing-key", "damaged-ciphertext"])
async def test_itglue_refresh_keeps_only_omitted_seed(monkeypatch, password_journal, path, scenario):
    row = {
        "organization_id": ORG, "source_system": "itglue", "source_id": SOURCE_ID,
        "name": "Original name", "has_totp": False,
        **docs_secrets.encrypt_with(KEYRING, ORG, TABLE, ROW_ID, {"password": "local", "notes": "local"}),
    }
    attrs = {"name": "Source name", "password": "upstream", "notes": "", "otp-enabled": False}
    if scenario == "explicit-clear":
        attrs["otp-secret"] = ""
    if scenario == "supplied":
        attrs["otp-secret"] = "JBSWY3DPEHPK3PXP"
    unreadable = scenario in {"missing-key", "damaged-ciphertext"}
    detail = {"id": SOURCE_ID, "type": "passwords", "attributes": attrs}
    writes = []
    records = {}

    async def get(table, row_id, **kwargs):
        if table == TABLE and row_id == ROW_ID:
            return SimpleNamespace(id=ROW_ID, data=dict(row))
        data = records.get((table, row_id))
        if data is None and table == migration.MAP_TABLE:
            data = {"source_updated_at": "2026-01-01T00:00:00Z"}
        return SimpleNamespace(id=row_id, data=dict(data)) if data is not None else None

    async def write(table, row_id, data, **kwargs):
        if table == TABLE:
            assert password_journal.locks
            writes.append(dict(data))
            row.update(data)
        else:
            records.setdefault((table, row_id), {}).update(data)
        return await get(table, row_id)

    async def query(table, **kwargs):
        rows = [await get(table, ROW_ID)] if table == TABLE else []
        return SimpleNamespace(documents=rows)

    async def fake_detail():
        # Another writer finished after sync/backfill captured its first snapshot.
        row.update(docs_secrets.encrypt_with(
            KEYRING, ORG, TABLE, ROW_ID, {"password": "local", "notes": "local", "otp_secret": SEED}
        ))
        row["has_totp"] = True
        if scenario == "missing-key":
            row["secret_key_version"] = 99
        if scenario == "damaged-ciphertext":
            row["secret_ciphertext"] = "damaged"
        return detail

    async def noop(*args, **kwargs):
        pass

    async def count(table, where):
        return sum(
            kind == table and all(data.get(k) == v for k, v in where.items())
            for (kind, _), data in records.items()
        )

    class Client:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        __aexit__ = noop

        async def iter_pages(self, endpoint, *, params, start_page):
            assert endpoint == "/organizations/source-org/relationships/passwords"
            source = {"id": SOURCE_ID, "attributes": {"updated-at": "2026-01-02T00:00:00Z"}}
            yield SimpleNamespace(records=[source], number=1)

        async def get_document(self, endpoint, *, params):
            assert endpoint == f"/passwords/{SOURCE_ID}"
            assert params["show_password"] == "true"
            return {"data": await fake_detail()}

    async def connection(*args, **kwargs):
        return SimpleNamespace(entity_id="source-org", config={"api_key": "dummy"})

    async def mappings(*args, **kwargs):
        return [SimpleNamespace(organization_id=ORG, entity_id="source-org", entity_name="Dummy IT Glue org")]

    store = SimpleNamespace(get=get, update=write, upsert=write, query=query, count=count, insert=noop)
    if path == "delta":
        dispatches = []

        async def dispatch(ref, *, input_data):
            dispatches.append((ref, input_data))
            return "test-execution"

        monkeypatch.setattr(migration, "tables", store)
        monkeypatch.setattr(migration, "integrations", SimpleNamespace(get=connection, list_mappings=mappings))
        monkeypatch.setattr(migration, "workflows", SimpleNamespace(execute=dispatch))
        monkeypatch.setattr(migration, "context", SimpleNamespace(is_platform_admin=True))
        monkeypatch.setattr(migration, "ITGlueClient", Client)
        monkeypatch.setattr(migration, "_KEYRING", KEYRING)
        async def no_children(*args, **kwargs):
            return []

        monkeypatch.setattr(migration, "_sync_resource_children", no_children)
        monkeypatch.setattr(migration, "_reconcile_resource", noop)
        monkeypatch.setattr(migration, "_record_unclassified_restriction", noop)
        started = await migration.docs_migration_start([ORG], resource_types=["passwords"], mode="delta")
        assert dispatches == [(migration.RUN_REF, {"run_id": started["run_id"]})]
        result = await migration.docs_migration_run(started["run_id"])
        if unreadable:
            assert result["status"] == "completed_with_errors" and result["counts"]["failed"] == 1
        else:
            assert result["status"] == "completed" and result["counts"]["succeeded"] == 1
            assert row["name"] == "Source name"
    else:
        async def load_keyring():
            return KEYRING

        monkeypatch.setattr(secrets, "tables", store)
        monkeypatch.setattr(secrets, "integrations", SimpleNamespace(get=connection))
        monkeypatch.setattr(secrets, "ITGlueClient", Client)
        monkeypatch.setattr(secrets, "initialize_keyring", noop)
        monkeypatch.setattr(secrets, "load_keyring", load_keyring)
        monkeypatch.setattr(secrets, "require_docs_admin", noop)
        monkeypatch.setattr(secrets, "caller_is_provider", lambda: True)
        result = await secrets.docs_secrets_backfill(force=True)
        assert (result["encrypted"], result["errors"]) == ((0, 1) if unreadable else (1, 0))

    assert not password_journal.locks
    if unreadable:
        assert writes == []
        assert row["secret_key_version"] == 99 or row["secret_ciphertext"] == "damaged"
    else:
        assert len(writes) == 1
        expected = {"password": "upstream"}
        if scenario == "omitted":
            expected["otp_secret"] = SEED
        if scenario == "supplied":
            expected["otp_secret"] = attrs["otp-secret"]
        assert docs_secrets.decrypt_with(KEYRING, ORG, TABLE, ROW_ID, row) == expected
        assert row["has_totp"] == ("otp_secret" in expected)
        assert row["has_notes"] is False and row["itglue_otp_enabled"] is False
