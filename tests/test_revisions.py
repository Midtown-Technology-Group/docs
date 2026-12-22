"""Revision history: edits keep the previous values; restore brings them back."""

from __future__ import annotations

import asyncio
from types import SimpleNamespace

import pytest

from functions import revisions as revision_workflows
from modules import assets, docs_access, revisions, asset_traits, record_journal as journal
from functions import record_writes as writes


class RecordTables:
    def __init__(self, rows):
        self.rows = rows
        self.writes = 0
        self.fail_audit = False

    @property
    def audits(self):
        return [data for (table, _), data in self.rows.items() if table == journal.AUDIT]

    async def query(self, table, limit, where=None, document_ids=None, **_):
        rows = [SimpleNamespace(id=k, data=dict(data)) for (t, k), data in self.rows.items()
                if t == table and (document_ids is None or k in document_ids) and all(data.get(f) in v["in"] if isinstance(v, dict) else data.get(f) == v for f, v in (where or {}).items())]
        return SimpleNamespace(documents=rows[:limit])

    async def upsert(self, table, row_id, data, **_):
        self.writes += 1
        if table == revisions.REVISIONS_TABLE:
            return await self.history.insert(table, data, id=row_id)
        if table == journal.AUDIT and self.fail_audit:
            raise RuntimeError("audit offline")
        self.rows[table, row_id] = dict(data)
        return await self.get(table, row_id)

    async def delete_document(self, table, row_id, **_):
        self.writes += 1
        del self.rows[table, row_id]

    async def get(self, table, row_id, **_):
        data = self.rows.get((table, row_id))
        return SimpleNamespace(id=row_id, data=dict(data)) if data is not None else None

    async def update(self, table, row_id, changes, **_):
        self.writes += 1
        self.rows[(table, row_id)].update(changes)
        return await self.get(table, row_id)

    async def insert(self, table, data, id=None, **_):
        await asyncio.sleep(0)
        row_id = id or str(self.writes)
        if (table, row_id) in self.rows:
            raise RuntimeError("duplicate")
        return await self.upsert(table, row_id, data)


@pytest.fixture
def env(monkeypatch, revision_store):
    from functions.upgrade import SEED_TYPE
    rows = {
        (asset_traits.TYPES_TABLE, assets.CONFIGURATION_TYPE_ID): SEED_TYPE,
        (assets.ASSETS_TABLE, "cfg-1"): {"organization_id": "org-a", "name": "Firewall", "traits": {"hostname": "fw-01"}, "flexible_asset_type_id": assets.CONFIGURATION_TYPE_ID, "restricted": False},
        ("docs-documents", "doc-1"): {"organization_id": "org-a", "name": "Runbook", "content": "Original", "restricted": False,
                                      "version_label": "2.0", "owner": "Operations", "last_reviewed_at": "2026-01-01", "next_review_at": "2026-07-01"},
        ("docs-passwords", "pw-1"): {"organization_id": "org-a", "name": "Admin", "restricted": False, "secret_ciphertext": "OLD", "secret_nonce": "N1", "has_password": True},
        (assets.ASSETS_TABLE, "cfg-b"): {"organization_id": "org-b", "name": "Other", "traits": {}, "flexible_asset_type_id": assets.CONFIGURATION_TYPE_ID, "restricted": False},
    }
    store = RecordTables(rows)
    ctx = SimpleNamespace(org_id="org-a", user_id="user-1", name="Pat", is_platform_admin=False, organization=SimpleNamespace(is_provider=False))
    store.history = revision_store

    async def organizations():
        return {"organizations": [{"id": "org-a"}, {"id": "org-b"}]}

    monkeypatch.setattr(writes, "docs_list_organizations", organizations)
    for module in (writes, journal, asset_traits, revision_workflows):
        monkeypatch.setattr(module, "tables", store)
    monkeypatch.setattr(journal, "context", ctx)
    monkeypatch.setattr(revision_workflows, "context", ctx)
    monkeypatch.setattr(revisions, "context", ctx)
    monkeypatch.setattr(docs_access, "context", ctx)
    return SimpleNamespace(store=store, revisions=revision_store, ctx=ctx)


def test_edit_keeps_a_revision_and_restore_brings_it_back(env) -> None:
    result = asyncio.run(revision_workflows.docs_update_record("configurations", "cfg-1", {"hostname": "fw-02"}))
    assert result["changed"] == ["Hostname"]
    assert env.store.rows[(assets.ASSETS_TABLE, "cfg-1")]["traits"]["hostname"] == "fw-02"

    listed = asyncio.run(revision_workflows.docs_list_revisions("configurations", "cfg-1"))
    [revision] = listed["revisions"]
    assert revision["changed"] == ["Hostname"] and revision["values"]["traits"]["hostname"] == "fw-01" and revision["actor_name"] == "Pat"

    asyncio.run(revision_workflows.docs_restore_revision(revision["id"]))
    assert env.store.rows[(assets.ASSETS_TABLE, "cfg-1")]["traits"]["hostname"] == "fw-01"
    actions = [row["action"] for row in env.revisions.rows.values()]
    assert sorted(actions) == ["edit", "restore"]  # the restore itself can be undone
    assert [audit["event_type"] for audit in env.store.audits] == ["record.updated", "record.restored"]


def test_asset_kinds_share_the_unified_table_but_keep_logical_history() -> None:
    assert revisions.tracked("configurations")[0] == assets.ASSETS_TABLE
    assert revisions.tracked("flexible-assets")[0] == assets.ASSETS_TABLE


@pytest.mark.parametrize(("effective_id", "expected_name"), [("user-1", "Pat"), ("run-as", None)])
def test_record_audit_and_both_revision_writers_attribute_original_caller(env, effective_id, expected_name):
    env.ctx.original_user_id = "user-1"
    env.ctx.user_id = effective_id

    asyncio.run(revision_workflows.docs_update_record("configurations", "cfg-1", {"hostname": "fw-02"}))
    document = env.store.rows[("docs-documents", "doc-1")]
    asyncio.run(revisions.record("documents", "doc-1", "org-a", document))

    [audit] = env.store.audits
    assert (audit["actor"], audit["actor_name"]) == ("user-1", expected_name)
    assert len(env.revisions.rows) == 2
    for row in env.revisions.rows.values():
        assert (row["actor_id"], row["actor_name"]) == ("user-1", expected_name)


def test_unchanged_saves_and_unknown_fields_are_rejected_or_skipped(env) -> None:
    assert asyncio.run(revision_workflows.docs_update_record("configurations", "cfg-1", {"hostname": "fw-01"}))["changed"] == []
    assert env.revisions.rows == {}
    with pytest.raises(docs_access.UserError, match="cannot be edited"):
        asyncio.run(revision_workflows.docs_update_record("configurations", "cfg-1", {"organization_id": "org-b"}))
    with pytest.raises(docs_access.UserError, match="cannot be edited"):
        asyncio.run(revision_workflows.docs_update_record("configurations", "cfg-1", {"restricted": False}))


def test_readers_view_but_cannot_edit_or_restore(env, docs_roles) -> None:
    asyncio.run(revision_workflows.docs_update_record("configurations", "cfg-1", {"hostname": "fw-02"}))
    revision_id = next(iter(env.revisions.rows))
    docs_roles.members = {"role-admin": set(), "role-editor": set(), "role-reader": {"user-1"}}
    assert asyncio.run(revision_workflows.docs_list_revisions("configurations", "cfg-1"))["revisions"]
    with pytest.raises(docs_access.UserError, match="Editor"):
        asyncio.run(revision_workflows.docs_restore_revision(revision_id))
    with pytest.raises(docs_access.UserError, match="Editor"):
        asyncio.run(revision_workflows.docs_update_record("configurations", "cfg-1", {"hostname": "fw-03"}))


def test_other_organizations_records_are_not_found(env) -> None:
    with pytest.raises(docs_access.UserError, match="not found"):
        asyncio.run(revision_workflows.docs_list_revisions("configurations", "cfg-b"))
    with pytest.raises(docs_access.UserError, match="not found"):
        asyncio.run(revision_workflows.docs_update_record("configurations", "cfg-b", {"name": "Mine"}))


def test_password_revisions_hide_secrets_but_restore_them(env, password_journal) -> None:
    before = env.store.rows[("docs-passwords", "pw-1")]
    asyncio.run(revisions.record("passwords", "pw-1", "org-a", dict(before)))
    env.store.rows[("docs-passwords", "pw-1")].update(secret_ciphertext="NEW", secret_nonce="N2")
    listed = asyncio.run(revision_workflows.docs_list_revisions("passwords", "pw-1"))
    [revision] = listed["revisions"]
    assert revision["changed"] == ["Password value"]
    assert "secret_ciphertext" not in revision["values"] and "secret_ciphertext" not in listed["current"]
    asyncio.run(revision_workflows.docs_restore_revision(revision["id"]))
    assert env.store.rows[("docs-passwords", "pw-1")]["secret_ciphertext"] == "OLD"


def test_password_archive_preserves_encrypted_state_history_and_audit(env, docs_roles) -> None:
    from functions import secrets
    from modules import docs_secrets

    docs_roles.members["role-admin"].clear()
    keyring = (1, {1: b"k" * 32})
    password = env.store.rows["docs-passwords", "pw-1"]
    encrypted = docs_secrets.encrypt_with(keyring, "org-a", secrets.PASSWORDS_TABLE, "pw-1", {"password": "fixture"})
    password.update(encrypted)
    asyncio.run(revision_workflows.docs_update_record("passwords", "pw-1", {"name": "Updated name"}))
    history = dict(env.revisions.rows)
    audit = env.store.audits

    assert asyncio.run(revision_workflows.docs_set_password_archived("pw-1", True))["archived"] is True
    assert password["archived"] is True
    assert asyncio.run(revision_workflows.docs_set_password_archived("pw-1", False))["archived"] is False
    assert password["archived"] is False
    assert {key: password[key] for key in encrypted} == encrypted
    [previous] = history.values()
    assert {key: previous["values"][key] for key in encrypted} == encrypted
    assert docs_secrets.decrypt_with(keyring, "org-a", secrets.PASSWORDS_TABLE, "pw-1", password) == {"password": "fixture"}
    assert env.revisions.rows == history and env.store.audits == audit


@pytest.mark.parametrize("denial", ["reader", "restricted", "another_org", "no_grant", "limited_staff"])
def test_password_archive_respects_existing_record_permissions(env, docs_roles, docs_grants, monkeypatch, denial) -> None:
    docs_roles.members["role-admin"].clear()
    password = env.store.rows["docs-passwords", "pw-1"]
    if denial == "reader":
        docs_roles.members["role-editor"].clear()
        docs_roles.members["role-reader"].add("user-1")
    elif denial == "restricted":
        password["restricted"] = True
    elif denial == "another_org":
        env.ctx.org_id = "org-b"
    elif denial == "no_grant":
        docs_grants.type_keys.remove("passwords")
    elif denial == "limited_staff":
        env.ctx.organization.is_provider = True

        async def staff_scope():
            return None, {"org-b"}

        monkeypatch.setattr(docs_access, "staff_scope", staff_scope)

    with pytest.raises(docs_access.UserError):
        asyncio.run(revision_workflows.docs_set_password_archived("pw-1", True))
    assert env.store.writes == 0


def test_document_metadata_is_visible_in_history_and_restored(env) -> None:
    before = dict(env.store.rows[("docs-documents", "doc-1")])
    asyncio.run(revisions.record("documents", "doc-1", "org-a", before))
    env.store.rows[("docs-documents", "doc-1")].update(owner=None, next_review_at="2027-01-01")

    listed = asyncio.run(revision_workflows.docs_list_revisions("documents", "doc-1"))
    [revision] = listed["revisions"]
    assert revision["changed"] == ["Owner", "Next review"]
    assert revision["values"]["owner"] == "Operations"

    asyncio.run(revision_workflows.docs_restore_revision(revision["id"]))
    restored = env.store.rows[("docs-documents", "doc-1")]
    assert restored["owner"] == "Operations"
    assert restored["next_review_at"] == "2026-07-01"


def test_document_restore_revalidates_metadata_from_revision_storage(env) -> None:
    before = dict(env.store.rows[("docs-documents", "doc-1")])
    asyncio.run(revisions.record("documents", "doc-1", "org-a", before))
    revision_id, revision = next(iter(env.revisions.rows.items()))
    revision["values"]["last_reviewed_at"] = "January 1, 2026"
    env.store.rows[("docs-documents", "doc-1")]["last_reviewed_at"] = "2027-01-01"

    with pytest.raises(docs_access.UserError, match="YYYY-MM-DD"):
        asyncio.run(revision_workflows.docs_restore_revision(revision_id))

    assert env.store.rows[("docs-documents", "doc-1")]["last_reviewed_at"] == "2027-01-01"


def test_history_is_capped_per_record(env) -> None:
    for index in range(revisions.KEEP_PER_RECORD + 5):
        asyncio.run(revision_workflows.docs_update_record("configurations", "cfg-1", {"hostname": f"fw-{index:03d}"}))
    assert len(env.revisions.rows) == revisions.KEEP_PER_RECORD


def provider(env):
    env.ctx.organization.is_provider = True


def item(values, kind="configurations", org="org-a", sid="42"):
    return {"kind": kind, "source_id": sid, "organization_id": org, "values": values}


def sync(values, kind="configurations", org="org-a", source="rmm"):
    result = asyncio.run(writes.docs_upsert_records(source, [item(values, kind, org)]))["results"][0]
    if result["outcome"] == "failed":
        raise docs_access.UserError(result["error"])
    return result


def test_provider_only_and_org_move(env):
    with pytest.raises(docs_access.UserError, match="provider"):
        sync({"name": "Device"})
    provider(env)
    for source in ("it-glue", "bifrost", "ITGlue", "manual"):
        with pytest.raises(docs_access.UserError, match="reserved"):
            sync({"name": "Device"}, source=source)
    with pytest.raises(docs_access.UserError, match="unavailable"):
        sync({"name": "Device"}, org="org-z")
    a = sync({"name": "Device", "configuration_type_name": "Laptop"})
    b = sync({"configuration_type_name": "Desktop"}, org="org-b")
    assert a["record_id"] == b["record_id"]
    assert b["changed"] == ["Type", "Organization"]
    assert env.store.rows[assets.ASSETS_TABLE, a["record_id"]]["organization_id"] == "org-b"
    assert sync({}, org="org-b")["outcome"] == "unchanged"
    assert sync({"name": "Other"}, source="other")["record_id"] != b["record_id"]


def test_concurrent_creation_replay_and_partial_update(env):
    provider(env)
    values = {"name": "Device", "hostname": "desk", "is_enabled": False, "notes": "Private notes",
              "installed_at": "2026-01-01", "interfaces": [{"n": 1}, {"n": 0}]}

    async def together():
        return await asyncio.gather(*(writes.docs_upsert_records("rmm", [item(values)])
                                      for _ in range(2)))

    first, second = [r["results"][0] for r in asyncio.run(together())]
    assert first["record_id"] == second["record_id"]
    assert sorted([first["outcome"], second["outcome"]]) == ["created", "unchanged"]
    assert len(env.revisions.rows) == 1
    count = env.store.writes
    assert sync({**values, "installed_at": "2025-12-31T19:00:00-05:00",
                 "interfaces": list(reversed(values["interfaces"]))})["outcome"] == "unchanged"
    assert env.store.writes == count
    assert sync({"primary_ip": "192.0.2.33"})["changed"] == ["Primary IP"]
    row = env.store.rows[assets.ASSETS_TABLE, first["record_id"]]
    assert row["traits"]["notes"] == "Private notes" and row["is_enabled"] is False
    assert [a["event_type"] for a in env.store.audits] == ["record.created", "record.updated"]
    assert env.store.audits[-1]["metadata"] == {"fields": ["Primary IP"], "source": "rmm"}
    assert "Private notes" not in str(env.store.audits)
    assert sync({"primary_ip": None})["outcome"] == "updated"
    assert row["traits"]["primary_ip"] is None


def test_failed_audit_replays_once(env):
    provider(env)
    env.store.fail_audit = True
    with pytest.raises(docs_access.UserError, match="interrupted"):
        sync({"name": "Device"})
    assert len(env.revisions.rows) == 1
    env.store.fail_audit = False
    assert sync({"name": "Device"})["outcome"] == "unchanged"
    assert len(env.revisions.rows) == 1
    assert [a["event_type"] for a in env.store.audits] == ["record.created"]
    assert not any(v.get("purpose") in ("lock", "pending") for v in env.store.rows.values())


def test_collision_ambiguous_legacy_and_archived(env):
    provider(env)
    row = env.store.rows[assets.ASSETS_TABLE, "cfg-1"]
    row.update(source_system="rmm", source_id="42")
    assert sync({"name": "Device"})["record_id"] == "cfg-1"
    row["archived"] = True
    with pytest.raises(docs_access.UserError, match="unavailable"):
        sync({"name": "Changed"})
    env.store.rows[assets.ASSETS_TABLE, "duplicate"] = dict(row)
    with pytest.raises(docs_access.UserError, match="Ambiguous"):
        sync({"name": "Changed"})


def test_manual_create_replay_and_identity(env):
    def create(name):
        return asyncio.run(writes.docs_create_record("configurations", "org-a", "request-1", {"name": name}))

    created = create("Device")
    assert create("Device")["outcome"] == "unchanged"
    with pytest.raises(docs_access.UserError, match="already completed"):
        create("Changed")
    assert env.store.rows[assets.ASSETS_TABLE, created["record_id"]]["source_system"] == "bifrost"
    assert env.store.audits[0]["metadata"]["source"] == "bifrost"
    assert len(env.revisions.rows) == 1


def test_custom_asset_history_preserves_hidden_and_restores_optional_fields(env):
    provider(env)
    kind = "flexible-assets"
    env.store.rows[asset_traits.TYPES_TABLE, "type-a"] = {"active": True, "fields": [
        {"key": "model", "name": "Model", "type": "text", "required": True},
        {"key": "ports", "name": "Ports", "type": "number"},
        {"key": "secret", "name": "Secret", "type": "password"},
    ]}
    values = {"name": "Switch", "flexible_asset_type_id": "type-a"}
    with pytest.raises(docs_access.UserError, match="required"):
        sync(values, kind)
    result = sync({**values, "traits": {"model": "ABC"}}, kind)
    rid = result["record_id"]
    row = env.store.rows[assets.ASSETS_TABLE, rid]
    row["traits"]["secret"] = "hidden"
    sync({"traits": {"ports": 0}}, kind)
    assert row["traits"] == {"model": "ABC", "ports": 0, "secret": "hidden"}
    history = asyncio.run(revision_workflows.docs_list_revisions(kind, rid))
    assert "hidden" not in str(history)
    assert env.store.audits[-1]["metadata"]["fields"] == ["traits.ports"]
    assert not any("hidden" in str(r) for r in env.revisions.rows.values() if r["action"] != "create")
    created = next(r for r in history["revisions"] if r["action"] == "create")
    asyncio.run(revision_workflows.docs_restore_revision(created["id"]))
    assert row["traits"] == {"model": "ABC", "secret": "hidden"}
    with pytest.raises(docs_access.UserError, match="protected"):
        sync({"traits": {"secret": "replacement"}}, kind)


def test_seeded_configuration_type_uses_its_admin_edited_schema_through_flexible_assets(env):
    provider(env)
    env.store.rows[asset_traits.TYPES_TABLE, assets.CONFIGURATION_TYPE_ID] = {
        "active": True,
        "name": "Managed devices",
        "fields": [{"key": "rack", "name": "Rack", "type": "text", "required": True}],
    }
    result = sync({"name": "Core switch", "flexible_asset_type_id": assets.CONFIGURATION_TYPE_ID,
                   "traits": {"rack": "A12"}}, "flexible-assets")
    assert env.store.rows[assets.ASSETS_TABLE, result["record_id"]]["traits"] == {"rack": "A12"}
    assert sync({"name": "Renamed"}, "flexible-assets")["record_id"] == result["record_id"]
    assert sync({"name": "Renamed"}, "flexible-assets")["outcome"] == "unchanged"
    assert env.store.rows[assets.ASSETS_TABLE, result["record_id"]]["traits"] == {"rack": "A12"}


def test_sync_rechecks_permissions_and_restrictions(env, docs_roles, monkeypatch):
    provider(env)
    rid = sync({"name": "Device"})["record_id"]
    docs_roles.members["role-admin"] = set()
    env.store.rows[assets.ASSETS_TABLE, rid]["restricted"] = True
    with pytest.raises(docs_access.UserError):
        sync({"name": "Changed"})
    env.store.rows[assets.ASSETS_TABLE, rid]["restricted"] = False
    async def limited():
        return {"documents"}, None
    monkeypatch.setattr(docs_access, "staff_scope", limited)
    with pytest.raises(docs_access.UserError, match="unavailable"):
        sync({"name": "Changed"})
    assert env.store.rows[assets.ASSETS_TABLE, rid]["name"] == "Device"


@pytest.mark.parametrize("boundary", ["record", "revision", "audit_ack", "cleanup"])
def test_interrupted_write_retry(env, monkeypatch, boundary):
    provider(env)
    rid = sync({"name": "Device"})["record_id"]
    method = {"record": "update", "revision": "upsert", "audit_ack": "upsert", "cleanup": "delete_document"}[boundary]
    original = getattr(env.store, method)

    async def interrupted(table, row_id, *args, **kwargs):
        if boundary == "record" or (boundary == "revision" and table == revisions.REVISIONS_TABLE):
            raise RuntimeError("interrupted")
        result = await original(table, row_id, *args, **kwargs)
        if (boundary == "audit_ack" and table == journal.AUDIT) or (
            boundary == "cleanup" and row_id == journal.key("pending", rid)
        ):
            raise RuntimeError("interrupted")
        return result

    monkeypatch.setattr(env.store, method, interrupted)
    with pytest.raises(docs_access.UserError, match="interrupted"):
        sync({"name": "Changed"})
    monkeypatch.setattr(env.store, method, original)
    sync({"name": "Changed"})
    assert len(env.revisions.rows) == 2
    assert [a["event_type"] for a in env.store.audits].count("record.updated") == 1
    assert env.store.rows[assets.ASSETS_TABLE, rid]["name"] == "Changed"


def test_batch_replay_uses_bulk_queries_and_no_writes(env, monkeypatch):
    provider(env)
    batch = [item({"name": f"Device {i}"}, org="org-a" if i % 2 else "org-b", sid=str(i)) for i in range(100)]
    created = asyncio.run(writes.docs_upsert_records("rmm", batch))
    assert created["created"] == 100
    writes_before = env.store.writes
    queries = []
    original = env.store.query

    async def query(table, **kwargs):
        queries.append(table)
        return await original(table, **kwargs)

    monkeypatch.setattr(env.store, "query", query)
    replay = asyncio.run(writes.docs_upsert_records("rmm", batch))
    assert replay["unchanged"] == 100
    assert env.store.writes == writes_before
    assert len(queries) == 2
    assert [r["source_id"] for r in replay["results"]] == [str(i) for i in range(100)]
    with pytest.raises(docs_access.UserError, match="100"):
        asyncio.run(writes.docs_upsert_records("rmm", batch + batch))


def test_mixed_results_and_duplicate_keys(env):
    provider(env)
    batch = [item({"name": "A"}), item({"name": "B"}, org="org-b"), item({"name": "C"}, sid="3"),
             item({"name": "Denied"}, sid="4", org="org-c"), item({"restricted": True}, sid="5")]
    result = asyncio.run(writes.docs_upsert_records("rmm", batch))
    assert result["created"] == 1 and result["failed"] == 4
    assert result["results"][2]["outcome"] == "created"
    assert len(env.store.audits) == 1


def test_cross_kind_conversion_recovery_and_retype(env, monkeypatch):
    provider(env)
    rid = sync({"name": "Edge", "is_enabled": False, "notes": "legacy configuration"})["record_id"]
    env.store.rows[assets.ASSETS_TABLE, rid].update(raw={"legacy": True}, secret_refs={"old": "secret"})
    for type_id in ("switch", "firewall"):
        env.store.rows[asset_traits.TYPES_TABLE, type_id] = {"active": True, "fields": [
            {"key": "model", "name": "Model", "type": "text", "required": True},
        ]}
    values = {"flexible_asset_type_id": "switch", "traits": {"model": "ABC"}}
    original = env.store.update

    async def interrupted(table, row_id, changes, **kwargs):
        if table == assets.ASSETS_TABLE and row_id == rid:
            raise RuntimeError("connection lost")
        return await original(table, row_id, changes, **kwargs)

    monkeypatch.setattr(env.store, "update", interrupted)
    with pytest.raises(docs_access.UserError, match="interrupted"):
        sync(values, "flexible-assets", "org-b")
    monkeypatch.setattr(env.store, "update", original)
    assert sync(values, "flexible-assets", "org-b")["record_id"] == rid
    asset = env.store.rows[assets.ASSETS_TABLE, rid]
    assert asset["flexible_asset_type_id"] == "switch" and asset["organization_id"] == "org-b" and asset["is_enabled"] is False and asset["name"] == "Edge"
    assert asset["raw"] is None and asset["secret_refs"] is None
    assert len(env.store.audits) == 2
    assert sync({"flexible_asset_type_id": "firewall"}, "flexible-assets", "org-b")["record_id"] == rid
    assert asset["flexible_asset_type_id"] == "firewall" and asset["traits"] == {"model": "ABC"}
    assert sync({"configuration_type_name": "Router"}, org="org-b")["record_id"] == rid
    assert env.store.rows[assets.ASSETS_TABLE, rid]["flexible_asset_type_id"] == assets.CONFIGURATION_TYPE_ID
    assert env.store.rows[assets.ASSETS_TABLE, rid]["name"] == "Edge"
    assert env.store.rows[assets.ASSETS_TABLE, rid]["traits"] == {"configuration_type_name": "Router"}


@pytest.mark.parametrize("allowed", [{"org-a"}, {"org-b"}])
def test_transfer_checks_both_orgs(env, monkeypatch, allowed):
    provider(env)
    rid = sync({"name": "Device"})["record_id"]

    async def limited():
        return None, allowed

    monkeypatch.setattr(docs_access, "staff_scope", limited)
    with pytest.raises(docs_access.UserError, match="unavailable"):
        sync({}, org="org-b")
    assert env.store.rows[assets.ASSETS_TABLE, rid]["organization_id"] == "org-a"


def test_integration_card_and_fields_share_identity_and_replay(env):
    provider(env)
    card = {"title": "NinjaOne", "icon": "Monitor", "fields": {"agent_version": {"display": "Agent version", "value": "v2"}, "Online": False, "Patches": 0}}

    def submit(values, payload):
        record = {**item(values), "card": payload}
        return asyncio.run(writes.docs_upsert_records("rmm", [record]))["results"][0]

    values = {"name": "Edge", "hostname": "edge-1"}
    created = submit(values, card)
    row = env.store.rows[assets.ASSETS_TABLE, created["record_id"]]
    assert row["integration_cards"]["rmm"]["fields"]["agent_version"] == {"display": "Agent version", "value": "v2"}
    assert "agent_version · Agent version: v2" in row["integration_card_search"]
    assert "Online: No" in row["integration_card_search"]
    assert "Patches: 0" in row["integration_card_search"]
    original = row["integration_cards"]["rmm"].copy()
    count = env.store.writes
    assert submit(values, card)["outcome"] == "unchanged"
    assert env.store.writes == count
    sync({"primary_ip": "192.0.2.1"})
    assert row["integration_cards"]["rmm"] == original
    count = len(env.revisions.rows)
    replacement = {"fields": {"Agent": "v3"}}
    env.store.fail_audit = True
    assert submit({}, replacement)["outcome"] == "failed"
    env.store.fail_audit = False
    assert submit({}, replacement)["outcome"] == "unchanged"
    assert row["integration_cards"]["rmm"]["title"] == "rmm"
    assert row["integration_cards"]["rmm"]["fields"]["Agent"]["value"] == "v3"
    assert "v2" not in row["integration_card_search"]
    assert row["traits"] == {"hostname": "edge-1", "primary_ip": "192.0.2.1"}
    assert env.store.audits[-1]["metadata"] == {"fields": ["Integration card"], "source": "rmm"}
    assert "NinjaOne" not in str(env.revisions.rows)
    assert submit({}, None)["changed"] == ["Integration card"]
    assert row["integration_cards"] is None
    assert row["integration_card_search"] is None
    assert len(env.revisions.rows) == count


def test_card_obeys_asset_access_and_does_not_follow_moves(env, docs_roles):
    provider(env)
    record = {**item({"name": "Router", "flexible_asset_type_id": assets.CONFIGURATION_TYPE_ID},
                     "flexible-assets"), "card": {"fields": {"Agent": "v2"}}}
    result = asyncio.run(writes.docs_upsert_records("rmm", [record]))["results"][0]
    row = env.store.rows[assets.ASSETS_TABLE, result["record_id"]]
    with pytest.raises(docs_access.UserError):
        asyncio.run(revision_workflows.docs_update_record("flexible-assets", result["record_id"], {"integration_card": None}))
    docs_roles.members["role-admin"] = set()
    row["restricted"] = True
    record.update(values={}, card=None)
    assert asyncio.run(writes.docs_upsert_records("rmm", [record]))["failed"] == 1
    assert row["integration_cards"]["rmm"]["fields"]["Agent"]["value"] == "v2"
    row["restricted"] = False
    sync({}, "flexible-assets", org="org-b")
    assert row["integration_cards"] is None
    assert row["integration_card_search"] is None


@pytest.mark.parametrize("invalid", [
    {"fields": {"api_key": {"display": "Account", "value": "private"}}},
    {"fields": {"id": {"display": "API key", "value": "private"}}},
    {"fields": {"API key": "private"}}, {"fields": {"X": {"html": "unsafe"}}},
    {"fields": {"X": "y"}, "icon": "https://example.org/icon.png"},
    {"fields": {"X": "y"}, "updated_at": "today"}, {"fields": {}},
    {"fields": {"Notes": "a" * 1025}}, {"fields": {"Load": float("inf")}},
])
def test_invalid_card_rejects_only_its_record_before_writing(env, invalid):
    provider(env)
    batch = [{**item({"name": "Bad"}), "card": invalid}, item({"name": "Good"}, sid="43")]
    result = asyncio.run(writes.docs_upsert_records("rmm", batch))
    assert [row["outcome"] for row in result["results"]] == ["failed", "created"]
    assert not any(row.get("name") == "Bad" for row in env.store.rows.values())


def linked_item(sid, rid=None, version="1", **kwargs):
    record = item({}, sid=sid, **kwargs)
    record["card"] = {"fields": {"Version": version}} if version is not None else None
    if rid:
        record["record_id"] = rid
    return record


def submit_record(source, record):
    return asyncio.run(writes.docs_upsert_records(source, [record]))["results"][0]


def test_secondary_sources_share_an_asset_and_preserve_original_matching(env):
    provider(env)
    original = {**linked_item("42"), "values": {"name": "Workstation", "hostname": "pc"}}
    rid = submit_record("rmm", original)["record_id"]
    asset = env.store.rows[assets.ASSETS_TABLE, rid]
    timestamp = asset["source_updated_at"]
    assert submit_record("edr", linked_item("42", rid))["record_id"] == rid
    assert submit_record("backup", linked_item("18", rid, "2"))["record_id"] == rid
    assert asset["source_system"] == "rmm" and asset["source_id"] == "42"
    assert asset["source_updated_at"] == timestamp
    assert set(asset["integration_cards"]) == {"rmm", "edr", "backup"}
    assert all(key in asset["integration_card_search"] for key in ("rmm", "edr", "backup"))
    assert len(env.revisions.rows) == 1
    assert submit_record("edr", {**linked_item("42", version="3"), "values": {"primary_ip": "192.0.2.8"}})["record_id"] == rid
    assert asset["traits"] == {"hostname": "pc", "primary_ip": "192.0.2.8"}
    assert sync({"hostname": "renamed"})["record_id"] == rid
    assert asset["integration_cards"]["edr"]["fields"]["Version"]["value"] == "3"
    assert submit_record("edr", linked_item("42", version=None))["outcome"] == "updated"
    assert set(asset["integration_cards"]) == {"rmm", "backup"}
    assert "edr" not in asset["integration_card_search"]
    assert submit_record("edr", linked_item("42"))["record_id"] == rid
    assert env.store.rows[assets.ASSETS_TABLE, rid]["traits"]["hostname"] == "renamed"
    assert submit_record("rmm", linked_item("42", "cfg-1"))["outcome"] == "failed"
    assert submit_record("edr", linked_item("42", "cfg-1"))["outcome"] == "failed"
    assert submit_record("edr", linked_item("different", rid))["outcome"] == "failed"
    assert submit_record("rmm", linked_item("different", rid))["outcome"] == "failed"
    assert submit_record("edr", linked_item("42", org="org-b"))["outcome"] == "failed"
    assert submit_record("edr", {**linked_item("42", kind="flexible-assets"),
                                 "values": {"flexible_asset_type_id": "other"}})["outcome"] == "failed"
    assert sync({}, org="org-b")["record_id"] == rid
    assert not asset["integration_cards"] and not asset["integration_card_search"]
    assert submit_record("edr", linked_item("42"))["outcome"] == "failed"
    assert asset["organization_id"] == "org-b"


def test_link_fails_closed_before_reserving_unauthorized_or_invalid_target(env, docs_roles):
    provider(env)
    docs_roles.members["role-admin"] = set()
    asset = env.store.rows[assets.ASSETS_TABLE, "cfg-1"]
    for target in ("missing", "cfg-b"):
        assert submit_record("edr", linked_item("1", target))["outcome"] == "failed"
    for flag in ("restricted", "archived"):
        asset[flag] = True
        assert submit_record("edr", linked_item("1", "cfg-1"))["outcome"] == "failed"
        asset[flag] = False
    assert submit_record("edr", {**linked_item("1", "cfg-1"), "values": {"primary_ip": "bad"}})["outcome"] == "failed"
    assert not any(table == writes.SOURCE_LINKS for table, _ in env.store.rows)
    assert submit_record("edr", linked_item("1", "cfg-1"))["outcome"] == "updated"
    del env.store.rows[assets.ASSETS_TABLE, "cfg-1"]
    assert submit_record("edr", {**linked_item("1"), "values": {"name": "new"}})["outcome"] == "failed"


def test_concurrent_linking_and_replay_do_not_overwrite_other_cards(env):
    provider(env)
    async def attach():
        return await asyncio.gather(*(writes.docs_upsert_records(source, [linked_item("1", "cfg-1")])
                                      for source in ("edr", "backup")))
    assert all(batch["updated"] == 1 for batch in asyncio.run(attach()))
    row = env.store.rows[assets.ASSETS_TABLE, "cfg-1"]
    assert set(row["integration_cards"]) == {"edr", "backup"}
    assert "source_system" not in row
    count = env.store.writes
    assert submit_record("backup", linked_item("1"))["outcome"] == "unchanged"
    assert env.store.writes == count
    env.store.fail_audit = True
    assert submit_record("other", linked_item("1", "cfg-1"))["outcome"] == "failed"
    env.store.fail_audit = False
    assert submit_record("other", linked_item("1"))["outcome"] == "unchanged"
    assert len(env.store.audits) == 3 and not env.revisions.rows


def test_one_external_identity_cannot_be_claimed_by_two_assets(env):
    provider(env)
    rid = sync({"name": "Other device"})["record_id"]
    async def attempt():
        return await asyncio.gather(*(writes.docs_upsert_records("edr", [linked_item("1", target)])
                                      for target in ("cfg-1", rid)))
    results = asyncio.run(attempt())
    assert sorted(r["results"][0]["outcome"] for r in results) == ["failed", "updated"]
    winner = next(r["results"][0]["record_id"] for r in results if r["updated"])
    assert submit_record("edr", linked_item("1"))["record_id"] == winner


def test_upgrade_single_card_on_first_link_preserves_legacy_source(env):
    provider(env)
    row = env.store.rows[assets.ASSETS_TABLE, "cfg-1"]
    row.update(source_system="rmm", source_id="42", integration_card={
        "title": "RMM", "fields": {"Version": "legacy"}, "updated_at": "2026-01-01T00:00:00Z",
    })
    assert submit_record("edr", linked_item("x", "cfg-1"))["outcome"] == "updated"
    assert row["integration_card"] is None
    assert row["integration_cards"]["rmm"]["fields"] == {"Version": "legacy"}
    assert "legacy" in row["integration_card_search"]
    assert sync({"name": "New name"})["record_id"] == "cfg-1"


def test_secondary_batch_replay_uses_four_bulk_queries(env, monkeypatch):
    provider(env)
    batch = [item({"name": f"Device {i}"}, sid=str(i)) for i in range(100)]
    primary = asyncio.run(writes.docs_upsert_records("rmm", batch))
    links = [linked_item(r["source_id"], r["record_id"]) for r in primary["results"]]
    assert asyncio.run(writes.docs_upsert_records("edr", links))["updated"] == 100
    original = env.store.query
    queries = []

    async def query(table, **kwargs):
        queries.append(table)
        return await original(table, **kwargs)

    monkeypatch.setattr(env.store, "query", query)
    count = env.store.writes
    replay = asyncio.run(writes.docs_upsert_records("edr", [linked_item(str(i)) for i in range(100)]))
    assert replay["unchanged"] == 100
    assert env.store.writes == count
    assert queries == [assets.ASSETS_TABLE, writes.SOURCE_LINKS, assets.ASSETS_TABLE, journal.JOURNAL]


def test_itglue_refresh_keeps_secondary_card_and_matching(env, monkeypatch):
    from functions import migration
    monkeypatch.setattr(migration, "tables", env.store)
    provider(env)
    row = env.store.rows[assets.ASSETS_TABLE, "cfg-1"]
    row.update(source_system="itglue", source_id="42")
    fresh = {**row, "name": "Updated in IT Glue"}
    assert submit_record("edr", linked_item("7", "cfg-1"))["outcome"] == "updated"
    spec = next(s for s in migration.RESOURCE_SPECS if s.name == "configurations")
    asyncio.run(migration._refresh_imported_asset(spec, "org-a", "42", "cfg-1", fresh))
    saved = env.store.rows[assets.ASSETS_TABLE, "cfg-1"]
    assert saved["name"] == "Updated in IT Glue"
    assert saved["integration_cards"] == row["integration_cards"]
    assert saved["integration_card_search"] == row["integration_card_search"]
    assert saved["docs_write_id"] == row["docs_write_id"]
    assert submit_record("edr", linked_item("7"))["outcome"] == "unchanged"
    with pytest.raises(docs_access.UserError, match="changed during import"):
        asyncio.run(migration._refresh_imported_asset(spec, "org-a", "43", "cfg-1", fresh))


def test_secondary_reservation_survives_interrupted_asset_write(env, monkeypatch):
    provider(env)
    update = env.store.update

    async def interrupted(*args, **kwargs):
        raise RuntimeError("storage unavailable")

    monkeypatch.setattr(env.store, "update", interrupted)
    first = submit_record("edr", linked_item("42", "cfg-1"))
    assert first["outcome"] == "failed"
    monkeypatch.setattr(env.store, "update", update)
    assert "integration_cards" not in env.store.rows[assets.ASSETS_TABLE, "cfg-1"]
    retry = submit_record("edr", linked_item("42"))
    assert (retry["record_id"], retry["outcome"]) == ("cfg-1", "updated")
    assert len(env.store.audits) == 1


def test_create_racing_with_link_cannot_establish_two_matches(env):
    provider(env)

    async def race():
        return await asyncio.gather(
            writes.docs_upsert_records("edr", [linked_item("1", "cfg-1")]),
            writes.docs_upsert_records("edr", [item({"name": "Device"}, sid="1")]),
        )

    asyncio.run(race())
    matches = [(key, row) for (table, key), row in env.store.rows.items()
               if table in (assets.ASSETS_TABLE, writes.SOURCE_LINKS)
               and row.get("source_system") == "edr" and row.get("source_id") == "1"]
    [(rid, data)] = matches
    assert submit_record("edr", linked_item("1"))["record_id"] == data.get("record_id", rid)
