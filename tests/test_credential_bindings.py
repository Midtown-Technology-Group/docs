"""Bifrost Vault credential bindings (Vault ADR-0008, contract v1). Synthetic fixtures only."""

from __future__ import annotations

import hashlib
import inspect
import json
import re
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace

import pytest
import yaml

from functions import credential_bindings as fn
from functions import migration
from modules import credential_bindings as cb
from modules.assets import CONFIGURATION_TYPE_ID
from modules.migration_core import RESOURCE_SPECS, source_map_id, stable_id

ROOT = Path(__file__).parents[1]
ORG = "11111111-1111-4111-8111-111111111111"
OTHER_ORG = "44444444-4444-4444-8444-444444444444"
SOURCE_ORG = "1000001"
PARENT = "2000002"
ASSET = "845505e0-2575-54a6-8fa9-45e654762871"
BATCH = "33333333-3333-4333-8333-333333333333"
BATCH_2 = "66666666-6666-4666-8666-666666666666"
BINDING = "22222222-2222-4222-8222-222222222222"
BINDING_2 = "55555555-5555-4555-8555-555555555555"
MIGRATED_AT = "2026-01-01T00:00:00Z"
MAPPING_ID = "mapping-synthetic-1"
MAPPING_AT = datetime(2026, 1, 1, tzinfo=timezone.utc)
MAP_ROW = source_map_id(ORG, "configurations", PARENT)


def _batch(bindings=None, batch_id=BATCH) -> str:
    return json.dumps({
        "batch_version": 1,
        "batch_id": batch_id,
        "bindings": bindings if bindings is not None else [_binding()],
    })


def _binding(**overrides) -> dict:
    return {"organization_id": ORG, "asset_kind": "configurations", "asset_id": ASSET,
            "purpose": "itglue_password", "binding_id": BINDING, **overrides}


class Tables:
    """In-memory tables: equality filters, insert refuses an existing ID."""

    def __init__(self) -> None:
        self.rows: dict[str, dict[str, dict]] = {}

    def put(self, table, row_id, data):
        self.rows.setdefault(table, {})[row_id] = dict(data)

    async def get(self, table, row_id, **_):
        data = self.rows.get(table, {}).get(row_id)
        return None if data is None else SimpleNamespace(id=row_id, data=dict(data))

    async def query(self, table, where=None, limit=100, offset=0, **_):
        matches = [SimpleNamespace(id=row_id, data=dict(data)) for row_id, data in self.rows.get(table, {}).items()
                   if all(data.get(key) == value for key, value in (where or {}).items())]
        return SimpleNamespace(documents=matches[offset:offset + limit])

    async def insert(self, table, data, id=None, **_):
        if id in self.rows.get(table, {}):
            raise RuntimeError("conflict")
        self.put(table, id, data)

    async def update(self, table, row_id, data, **_):
        self.rows[table][row_id].update(data)

    async def upsert(self, table, row_id, data, **_):
        self.put(table, row_id, data)

    async def delete_document(self, table, row_id, **_):
        self.rows.get(table, {}).pop(row_id, None)


@pytest.fixture
def world(monkeypatch):
    tables = Tables()
    mapping = {"entity": SOURCE_ORG, "id": MAPPING_ID, "updated_at": MAPPING_AT, "raises": False}
    orgs = {ORG: True, OTHER_ORG: True}

    async def get_mapping(name, scope=None, **_):
        assert name == "IT Glue" and scope is not None
        if mapping["raises"]:
            raise RuntimeError("integration unavailable")
        if scope not in orgs:
            return None
        return SimpleNamespace(organization_id=scope, entity_id=mapping["entity"], id=mapping["id"],
                               updated_at=mapping["updated_at"])

    async def get_org(org_id):
        if org_id not in orgs:
            raise RuntimeError("missing")
        return SimpleNamespace(id=org_id, is_active=orgs[org_id])

    async def admin(*args, **kwargs):
        return None

    monkeypatch.setattr(cb, "tables", tables)
    monkeypatch.setattr(fn, "tables", tables)
    monkeypatch.setattr(migration, "tables", tables)
    monkeypatch.setattr(fn.integrations, "get_mapping", get_mapping)
    monkeypatch.setattr(fn.organizations, "get", get_org)
    monkeypatch.setattr(fn, "require_provider_admin", admin)

    tables.put("docs-source-map", MAP_ROW, {
        "organization_id": ORG, "source_organization_id": SOURCE_ORG, "source_organization_name": None,
        "resource_type": "configurations", "source_id": PARENT, "destination_id": ASSET,
        "source_updated_at": MIGRATED_AT, "source_fingerprint": "sha256:synthetic", "migrated_at": MIGRATED_AT,
    })
    tables.put("docs-assets", ASSET, {
        "organization_id": ORG, "flexible_asset_type_id": CONFIGURATION_TYPE_ID, "archived": False,
        "source_system": "itglue", "source_id": PARENT,
    })
    return SimpleNamespace(tables=tables, mapping=mapping, orgs=orgs)


def _evidence(batch_text: str, **overrides) -> cb.Provenance:
    parsed = cb.parse_batch(batch_text)
    now = datetime.now(timezone.utc)
    values = dict(batch_digest=parsed.digest, organization_id=parsed.organization_id,
                  source_organization_id=SOURCE_ORG, mapping_id=MAPPING_ID,
                  mapping_updated_at=MAPPING_AT.isoformat(), issued_at=now - timedelta(minutes=1),
                  expires_at=now + timedelta(minutes=10), crosswalk={ASSET: MIGRATED_AT})
    values.update(overrides)
    return cb.Provenance(**values)


@pytest.fixture
def trust(monkeypatch):
    """A synthetic attach verifier: the provenance argument carries the evidence to return."""
    monkeypatch.setattr(cb, "verify_provenance", lambda batch_text, batch, provenance: provenance)


@pytest.fixture
def display(monkeypatch):
    """A synthetic display-continuity verifier."""
    monkeypatch.setattr(cb, "verify_display_continuity", lambda row, current: True)


async def _shown() -> dict:
    return await fn.docs_credential_placeholders(ORG, "configurations", ASSET)


# ---- contract shape -----------------------------------------------------------------

def test_the_adr_sample_ids_recompute_exactly() -> None:
    assert cb.expected_asset_id(ORG, "configurations", PARENT) == ASSET
    assert stable_id(ORG, "configurations", PARENT) == ASSET


def test_the_digest_covers_the_exact_bytes() -> None:
    text = _batch()
    assert cb.parse_batch(text).digest == hashlib.sha256(text.encode("utf-8")).hexdigest()
    reformatted = json.dumps(json.loads(text), indent=2)
    assert cb.parse_batch(reformatted).digest == hashlib.sha256(reformatted.encode("utf-8")).hexdigest()
    assert cb.parse_batch(reformatted).digest != cb.parse_batch(text).digest


def test_the_adr_sample_batch_parses() -> None:
    parsed = cb.parse_batch(_batch())
    assert parsed.batch_id == BATCH and parsed.organization_id == ORG
    assert [b.as_dict() for b in parsed.bindings] == [_binding()]


@pytest.mark.parametrize("text, message", [
    ('{"batch_version": 1, "batch_version": 1, "batch_id": "%s", "bindings": []}' % BATCH, "Duplicate key"),
    (json.dumps({"batch_version": 1, "batch_id": BATCH, "bindings": [_binding()], "extra": 1}), "missing or unknown"),
    (json.dumps({"batch_version": 1, "batch_id": BATCH}), "missing or unknown"),
    (json.dumps({"batch_version": 2, "batch_id": BATCH, "bindings": [_binding()]}), "version"),
    (json.dumps({"batch_version": True, "batch_id": BATCH, "bindings": [_binding()]}), "version"),
    (json.dumps({"batch_version": 1.0, "batch_id": BATCH, "bindings": [_binding()]}), "version"),
    (_batch(batch_id=ASSET), "UUIDv4"),
    (_batch(batch_id="AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA"), "canonical"),
    (_batch([]), "no bindings"),
    (_batch([{**_binding(), "title": "x"}]), "missing or unknown"),
    (_batch([_binding(asset_kind="contacts")]), "asset kind"),
    (_batch([_binding(asset_kind="passwords")]), "asset kind"),
    (_batch([_binding(purpose="reveal")]), "purpose"),
    (_batch([_binding(binding_id=ASSET)]), "UUIDv4"),
    (_batch([_binding(asset_kind="organization")]), "its own organization"),
    (_batch([_binding(), _binding()]), "more than once"),
    (_batch([_binding(), _binding(organization_id=OTHER_ORG, binding_id=BINDING_2)]), "exactly one organization"),
    (_batch([_binding(asset_id=1)]), "must be a string"),
    ("not json", "not valid JSON"),
])
def test_malformed_batches_are_rejected(text, message) -> None:
    with pytest.raises(cb.BindingError, match=message):
        cb.parse_batch(text)


def test_duplicate_key_errors_never_echo_the_key() -> None:
    with pytest.raises(cb.BindingError) as caught:
        cb.parse_batch('{"<script>secret</script>": 1, "<script>secret</script>": 2}')
    assert "script" not in str(caught.value) and "secret" not in str(caught.value)


def test_a_parsed_object_is_not_accepted_in_place_of_the_exact_text() -> None:
    with pytest.raises(cb.BindingError, match="exact JSON text"):
        cb.parse_batch(json.loads(_batch()))


# ---- target validation -----------------------------------------------------------------

_OWNED = {"organization_id": ORG, "source_system": "itglue", "source_id": PARENT}


@pytest.mark.parametrize("row, kind, ok", [
    ({**_OWNED, "flexible_asset_type_id": CONFIGURATION_TYPE_ID}, "configurations", True),
    ({**_OWNED, "flexible_asset_type_id": "type-9"}, "flexible_assets", True),
    (_OWNED, "flexible_assets", False),
    ({**_OWNED, "flexible_asset_type_id": ""}, "flexible_assets", False),
    ({**_OWNED, "flexible_asset_type_id": CONFIGURATION_TYPE_ID}, "flexible_assets", False),
    ({"organization_id": ORG, "flexible_asset_type_id": CONFIGURATION_TYPE_ID}, "configurations", False),
    ({**_OWNED, "source_id": "other", "flexible_asset_type_id": CONFIGURATION_TYPE_ID}, "configurations", False),
    ({**_OWNED, "source_system": "native"}, "documents", False),
    ({**_OWNED, "archived": True}, "documents", False),
    ({**_OWNED, "archived": "yes"}, "documents", False),
    ({**_OWNED, "organization_id": OTHER_ORG}, "documents", False),
    (_OWNED, "documents", True),
])
def test_live_targets_are_typed_owned_and_unarchived(row, kind, ok) -> None:
    assert cb.is_live_target(row, ORG, kind, PARENT) is ok


# ---- crosswalk -----------------------------------------------------------------------

@pytest.mark.asyncio
async def test_crosswalk_projects_only_live_consistent_parents(world) -> None:
    t = world.tables
    archived = stable_id(ORG, "documents", "2000003")
    t.put("docs-source-map", "m-archived", {"organization_id": ORG, "source_organization_id": SOURCE_ORG,
          "resource_type": "documents", "source_id": "2000003", "destination_id": archived, "migrated_at": MIGRATED_AT})
    t.put("docs-documents", archived, {"organization_id": ORG, "archived": True, "source_system": "itglue",
                                       "source_id": "2000003"})
    wrong_kind = stable_id(ORG, "flexible_assets", "2000004")
    t.put("docs-source-map", "m-kind", {"organization_id": ORG, "source_organization_id": SOURCE_ORG,
          "resource_type": "flexible_assets", "source_id": "2000004", "destination_id": wrong_kind,
          "migrated_at": MIGRATED_AT})
    t.put("docs-assets", wrong_kind, {"organization_id": ORG, "flexible_asset_type_id": CONFIGURATION_TYPE_ID,
                                      "source_system": "itglue", "source_id": "2000004"})
    t.put("docs-source-map", "m-other-source", {"organization_id": ORG, "source_organization_id": "9999999",
          "resource_type": "domains", "source_id": "1", "destination_id": stable_id(ORG, "domains", "1")})
    t.put("docs-source-map", "m-bad-id", {"organization_id": ORG, "source_organization_id": SOURCE_ORG,
          "resource_type": "locations", "source_id": "7", "destination_id": OTHER_ORG})
    t.put("docs-source-map", "m-org", {"organization_id": ORG, "source_organization_id": SOURCE_ORG,
          "resource_type": "organization", "source_id": SOURCE_ORG, "destination_id": ORG})

    result = await fn.docs_credential_crosswalk(ORG)

    assert result["rows"] == [{
        "crosswalk_version": 1, "source_system": "itglue", "source_organization_id": SOURCE_ORG,
        "parent_kind": "configurations", "parent_source_id": PARENT, "organization_id": ORG,
        "asset_kind": "configurations", "asset_id": ASSET, "imported_at": MIGRATED_AT,
    }]
    assert tuple(result["rows"][0]) == cb.CROSSWALK_FIELDS
    assert (result["mapping_id"], result["mapping_updated_at"]) == (MAPPING_ID, MAPPING_AT.isoformat())
    assert result["held"] == {"mapping_mismatch": 1, "inconsistent_id": 1, "not_live": 2}
    assert "fingerprint" not in json.dumps(result)


@pytest.mark.asyncio
async def test_crosswalk_refuses_an_inactive_organization(world) -> None:
    world.orgs[ORG] = False
    with pytest.raises(Exception, match="no active IT Glue mapping"):
        await fn.docs_credential_crosswalk(ORG)


# ---- attach --------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_attach_and_display_fail_closed_until_qualified(world) -> None:
    with pytest.raises(Exception, match="provenance is not qualified"):
        await fn.docs_credential_bindings_attach(_batch(), {"anything": "at all"})
    assert world.tables.rows.get(cb.BINDINGS_TABLE) is None
    assert world.tables.rows.get(cb.BATCHES_TABLE) is None
    assert cb.verify_display_continuity({}, {}) is False


@pytest.mark.asyncio
async def test_attach_then_exact_replay_and_same_scope_rebinding(world, trust, display) -> None:
    text = _batch()
    first = await fn.docs_credential_bindings_attach(text, _evidence(text))
    assert first == {"batch_id": BATCH, "status": "applied", "attached": 1, "unchanged": 0}
    row = world.tables.rows[cb.BINDINGS_TABLE][BINDING]
    assert row["state"] == "active" and row["verified_imported_at"] == MIGRATED_AT
    assert set(row) == {"organization_id", "asset_kind", "asset_id", "purpose", "source_organization_id",
                        "mapping_id", "mapping_updated_at", "verified_imported_at", "batch_id", "state", "attached_at"}
    attached_at = row["attached_at"]

    assert (await fn.docs_credential_bindings_attach(text, _evidence(text)))["status"] == "already_applied"

    again = _batch(batch_id=BATCH_2)
    result = await fn.docs_credential_bindings_attach(again, _evidence(again))
    assert result["attached"] == 0 and result["unchanged"] == 1
    assert world.tables.rows[cb.BINDINGS_TABLE][BINDING]["attached_at"] == attached_at
    assert await _shown() == {"credentials": 1, "suppressed": 0}


@pytest.mark.asyncio
async def test_replaying_an_applied_batch_after_withdrawal_is_rejected(world, trust) -> None:
    text = _batch()
    await fn.docs_credential_bindings_attach(text, _evidence(text))
    await cb.withdraw_asset_bindings(ORG, "configurations", ASSET, "test")
    with pytest.raises(Exception, match="withdrawn and cannot be reused"):
        await fn.docs_credential_bindings_attach(text, _evidence(text))


@pytest.mark.asyncio
async def test_replaying_an_applied_batch_revalidates_the_target(world, trust) -> None:
    text = _batch()
    await fn.docs_credential_bindings_attach(text, _evidence(text))
    world.tables.rows["docs-assets"][ASSET]["archived"] = True
    with pytest.raises(Exception, match="archived"):
        await fn.docs_credential_bindings_attach(text, _evidence(text))


@pytest.mark.asyncio
async def test_a_row_missing_from_an_applied_batch_is_never_recreated(world, trust) -> None:
    text = _batch()
    await fn.docs_credential_bindings_attach(text, _evidence(text))
    del world.tables.rows[cb.BINDINGS_TABLE][BINDING]
    with pytest.raises(Exception, match="missing from an applied batch"):
        await fn.docs_credential_bindings_attach(text, _evidence(text))
    assert BINDING not in world.tables.rows[cb.BINDINGS_TABLE]


@pytest.mark.asyncio
async def test_same_tuple_under_a_changed_approved_scope_is_rejected(world, trust) -> None:
    text = _batch()
    await fn.docs_credential_bindings_attach(text, _evidence(text))
    world.mapping["entity"] = "1000002"
    world.tables.rows["docs-source-map"][MAP_ROW]["source_organization_id"] = "1000002"
    again = _batch(batch_id=BATCH_2)
    with pytest.raises(Exception, match="different approved pair or mapping"):
        await fn.docs_credential_bindings_attach(again, _evidence(again, source_organization_id="1000002"))


@pytest.mark.asyncio
async def test_same_tuple_after_remap_and_restore_is_rejected(world, trust) -> None:
    text = _batch()
    await fn.docs_credential_bindings_attach(text, _evidence(text))
    world.mapping["updated_at"] = MAPPING_AT + timedelta(days=2)
    again = _batch(batch_id=BATCH_2)
    with pytest.raises(Exception, match="different approved pair or mapping"):
        await fn.docs_credential_bindings_attach(
            again, _evidence(again, mapping_updated_at=world.mapping["updated_at"].isoformat()))


@pytest.mark.asyncio
async def test_reused_batch_id_with_changed_bytes_is_rejected(world, trust) -> None:
    text = _batch()
    await fn.docs_credential_bindings_attach(text, _evidence(text))
    reformatted = json.dumps(json.loads(text), indent=1)  # same bindings, different whitespace
    with pytest.raises(Exception, match="already used with different content"):
        await fn.docs_credential_bindings_attach(reformatted, _evidence(reformatted))
    changed = _batch([_binding(binding_id=BINDING_2)])
    with pytest.raises(Exception, match="already used with different content"):
        await fn.docs_credential_bindings_attach(changed, _evidence(changed))
    assert set(world.tables.rows[cb.BINDINGS_TABLE]) == {BINDING}


@pytest.mark.asyncio
async def test_unknown_batch_state_is_rejected(world, trust) -> None:
    text = _batch()
    await fn.docs_credential_bindings_attach(text, _evidence(text))
    world.tables.rows[cb.BATCHES_TABLE][BATCH]["status"] = "half-done"
    with pytest.raises(Exception, match="unknown state"):
        await fn.docs_credential_bindings_attach(text, _evidence(text))


@pytest.mark.asyncio
async def test_a_bad_binding_rejects_the_whole_batch_before_any_write(world, trust) -> None:
    text = _batch()
    await fn.docs_credential_bindings_attach(text, _evidence(text))
    mixed_id = "77777777-7777-4777-8777-777777777777"
    mixed = _batch([
        _binding(binding_id=BINDING_2),
        _binding(asset_kind="documents", asset_id=stable_id(ORG, "documents", "2000009")),  # BINDING reused
    ], batch_id=mixed_id)
    with pytest.raises(Exception, match="different record"):
        await fn.docs_credential_bindings_attach(mixed, _evidence(mixed))
    assert set(world.tables.rows[cb.BINDINGS_TABLE]) == {BINDING}
    assert mixed_id not in world.tables.rows[cb.BATCHES_TABLE]


@pytest.mark.asyncio
async def test_an_interrupted_batch_shows_nothing_until_an_exact_retry_applies_it(
    world, trust, display, monkeypatch
) -> None:
    text = _batch([_binding(), _binding(binding_id=BINDING_2)])
    real_insert = world.tables.insert
    calls = {"n": 0}

    async def flaky_insert(table, data, id=None, **kw):
        if table == cb.BINDINGS_TABLE:
            calls["n"] += 1
            if calls["n"] == 2:
                raise RuntimeError("worker lost")
        return await real_insert(table, data, id=id, **kw)

    monkeypatch.setattr(world.tables, "insert", flaky_insert)
    with pytest.raises(RuntimeError, match="worker lost"):
        await fn.docs_credential_bindings_attach(text, _evidence(text))
    assert world.tables.rows[cb.BINDINGS_TABLE][BINDING]["state"] == "pending"
    assert world.tables.rows[cb.BATCHES_TABLE][BATCH]["status"] == "applying"
    assert await _shown() == {"credentials": 0, "suppressed": 1}

    # Another batch cannot publish the pending row as a no-op.
    other = _batch(batch_id=BATCH_2)
    with pytest.raises(Exception, match="another batch that is not applied"):
        await fn.docs_credential_bindings_attach(other, _evidence(other))

    result = await fn.docs_credential_bindings_attach(text, _evidence(text))
    assert result["status"] == "applied" and result["attached"] == 1
    assert {r["state"] for r in world.tables.rows[cb.BINDINGS_TABLE].values()} == {"active"}
    assert await _shown() == {"credentials": 2, "suppressed": 0}


@pytest.mark.asyncio
async def test_a_failed_pre_commit_recheck_leaves_rows_pending(world, trust, display, monkeypatch) -> None:
    text = _batch()
    real_insert = world.tables.insert

    async def remap_during_insert(table, data, id=None, **kw):
        await real_insert(table, data, id=id, **kw)
        if table == cb.BINDINGS_TABLE:
            world.mapping["updated_at"] = MAPPING_AT + timedelta(seconds=1)

    monkeypatch.setattr(world.tables, "insert", remap_during_insert)
    with pytest.raises(Exception, match="differs from the approved pair"):
        await fn.docs_credential_bindings_attach(text, _evidence(text))
    assert world.tables.rows[cb.BINDINGS_TABLE][BINDING]["state"] == "pending"
    assert await _shown() == {"credentials": 0, "suppressed": 1}


@pytest.mark.asyncio
async def test_inconsistent_own_batch_rows_are_rejected(world, trust) -> None:
    text = _batch()
    await fn.docs_credential_bindings_attach(text, _evidence(text))
    world.tables.rows[cb.BINDINGS_TABLE][BINDING]["state"] = "pending"
    with pytest.raises(Exception, match="still pending in an applied batch"):
        await fn.docs_credential_bindings_attach(text, _evidence(text))
    world.tables.rows[cb.BATCHES_TABLE].clear()
    world.tables.rows[cb.BINDINGS_TABLE][BINDING]["state"] = "active"
    with pytest.raises(Exception, match="without its batch receipt"):
        await fn.docs_credential_bindings_attach(text, _evidence(text))


_BOUNDARIES = ["after_receipt", "after_first_insert", "after_second_insert",
               "after_first_activation", "after_last_activation", "after_commit"]


@pytest.mark.asyncio
@pytest.mark.parametrize("point", _BOUNDARIES)
async def test_every_interruption_boundary_is_hidden_and_resumable(point, world, trust, display, monkeypatch) -> None:
    text = _batch([_binding(), _binding(binding_id=BINDING_2)])
    proof = _evidence(text)
    insert, update = world.tables.insert, world.tables.update

    def stop(name):
        if name == point:
            raise RuntimeError("synthetic interruption")

    async def add(table, data, id=None, **kw):
        await insert(table, data, id=id, **kw)
        stop("after_receipt" if table == cb.BATCHES_TABLE
             else "after_first_insert" if id == BINDING else "after_second_insert")

    async def change(table, row_id, data, **kw):
        await update(table, row_id, data, **kw)
        stop("after_commit" if table == cb.BATCHES_TABLE
             else "after_first_activation" if row_id == BINDING else "after_last_activation")

    with monkeypatch.context() as m:
        m.setattr(world.tables, "insert", add)
        m.setattr(world.tables, "update", change)
        with pytest.raises(RuntimeError, match="synthetic interruption"):
            await fn.docs_credential_bindings_attach(text, proof)
    committed = point == "after_commit"  # the final response was lost
    assert (await _shown())["credentials"] == (2 if committed else 0)

    result = await fn.docs_credential_bindings_attach(text, proof)
    assert result["status"] == ("already_applied" if committed else "applied")
    assert await _shown() == {"credentials": 2, "suppressed": 0}
    assert set(world.tables.rows[cb.BINDINGS_TABLE]) == {BINDING, BINDING_2}
    assert world.tables.rows[cb.BATCHES_TABLE][BATCH]["status"] == "applied"


@pytest.mark.asyncio
@pytest.mark.parametrize("event", ["missing", "withdrawn", "mapping_clock", "expiry", "target_archived"])
async def test_the_commit_gate_rechecks_the_final_set_scope_and_time(event, world, trust, display, monkeypatch) -> None:
    text = _batch([_binding(), _binding(binding_id=BINDING_2)])
    proof = _evidence(text)
    update = world.tables.update

    async def update_and_change(table, row_id, data, **kw):
        await update(table, row_id, data, **kw)
        if table == cb.BINDINGS_TABLE and row_id == BINDING:
            if event == "missing":
                del world.tables.rows[cb.BINDINGS_TABLE][BINDING_2]
            if event == "withdrawn":
                world.tables.rows[cb.BINDINGS_TABLE][BINDING_2]["state"] = cb.WITHDRAWN
            if event == "mapping_clock":
                world.mapping["updated_at"] = MAPPING_AT + timedelta(minutes=2)
            if event == "expiry":
                monkeypatch.setattr(fn, "_now", lambda: proof.expires_at)
            if event == "target_archived":
                world.tables.rows["docs-assets"][ASSET]["archived"] = True

    monkeypatch.setattr(world.tables, "update", update_and_change)
    with pytest.raises(fn.UserError):
        await fn.docs_credential_bindings_attach(text, proof)
    assert world.tables.rows[cb.BATCHES_TABLE][BATCH]["status"] == "applying"
    assert (await _shown())["credentials"] == 0


@pytest.mark.asyncio
async def test_expiry_during_the_final_scope_reads_blocks_the_receipt(world, trust, display, monkeypatch) -> None:
    text = _batch()
    proof = _evidence(text)
    original = fn._active_organization

    async def active_then_expire(organization_id):
        result = await original(organization_id)
        row = world.tables.rows.get(cb.BINDINGS_TABLE, {}).get(BINDING, {})
        if row.get("state") == cb.ACTIVE and world.tables.rows[cb.BATCHES_TABLE][BATCH]["status"] == "applying":
            monkeypatch.setattr(fn, "_now", lambda: proof.expires_at)
        return result

    monkeypatch.setattr(fn, "_active_organization", active_then_expire)
    with pytest.raises(fn.UserError, match="validity window"):
        await fn.docs_credential_bindings_attach(text, proof)
    assert world.tables.rows[cb.BATCHES_TABLE][BATCH]["status"] == "applying"
    assert (await _shown())["credentials"] == 0


@pytest.mark.asyncio
async def test_the_commit_gate_rejects_a_row_that_fell_back_to_pending(world, trust, display, monkeypatch) -> None:
    text = _batch([_binding(), _binding(binding_id=BINDING_2)])
    update = world.tables.update

    async def update_and_revert(table, row_id, data, **kw):
        await update(table, row_id, data, **kw)
        if table == cb.BINDINGS_TABLE and row_id == BINDING_2:
            world.tables.rows[cb.BINDINGS_TABLE][BINDING]["state"] = cb.PENDING

    monkeypatch.setattr(world.tables, "update", update_and_revert)
    with pytest.raises(fn.UserError, match="not activated"):
        await fn.docs_credential_bindings_attach(text, _evidence(text))
    assert world.tables.rows[cb.BATCHES_TABLE][BATCH]["status"] == "applying"


@pytest.mark.asyncio
async def test_the_display_verifier_receives_each_document_binding_id(world, trust, monkeypatch) -> None:
    text = _batch([_binding(), _binding(binding_id=BINDING_2)])
    await fn.docs_credential_bindings_attach(text, _evidence(text))
    # A forged body field must not stand in for the document ID.
    world.tables.rows[cb.BINDINGS_TABLE][BINDING]["binding_id"] = BINDING_2
    seen = []

    def verify(row, current):
        seen.append(row.get("binding_id"))
        return row.get("binding_id") == BINDING_2

    monkeypatch.setattr(cb, "verify_display_continuity", verify)
    counts = await _shown()
    assert sorted(seen) == sorted([BINDING, BINDING_2])
    assert counts == {"credentials": 1, "suppressed": 1}
    assert set(counts) == {"credentials", "suppressed"}


@pytest.mark.asyncio
async def test_another_batchs_pending_row_is_never_adopted_even_if_its_batch_reads_applied(world, trust) -> None:
    text = _batch()
    await fn.docs_credential_bindings_attach(text, _evidence(text))
    world.tables.rows[cb.BINDINGS_TABLE][BINDING]["state"] = "pending"
    again = _batch(batch_id=BATCH_2)
    with pytest.raises(Exception, match="another batch that is not applied"):
        await fn.docs_credential_bindings_attach(again, _evidence(again))
    assert world.tables.rows[cb.BINDINGS_TABLE][BINDING]["state"] == "pending"


@pytest.mark.asyncio
async def test_distinct_bindings_on_one_record_never_overwrite_each_other(world, trust, display) -> None:
    text = _batch([_binding(), _binding(binding_id=BINDING_2)])
    result = await fn.docs_credential_bindings_attach(text, _evidence(text))
    assert result["attached"] == 2
    assert set(world.tables.rows[cb.BINDINGS_TABLE]) == {BINDING, BINDING_2}
    assert await _shown() == {"credentials": 2, "suppressed": 0}


@pytest.mark.asyncio
@pytest.mark.parametrize("mutate, message", [
    (lambda w: w.tables.rows["docs-source-map"][MAP_ROW].update(migrated_at="2026-02-02T00:00:00Z"),
     "changed since Vault verified"),
    (lambda w: w.tables.rows["docs-source-map"][MAP_ROW].update(source_id="2000099"), "inconsistent"),
    (lambda w: w.tables.rows["docs-assets"][ASSET].update(archived=True), "archived"),
    (lambda w: w.tables.rows["docs-assets"][ASSET].update(flexible_asset_type_id="type-9"), "different kind"),
    (lambda w: w.tables.rows["docs-assets"][ASSET].pop("source_system"), "not source-owned"),
    (lambda w: w.tables.rows["docs-source-map"][MAP_ROW].update(source_organization_id="1000002"),
     "different source organization"),
    (lambda w: w.tables.rows["docs-source-map"].clear(), "no unique live source mapping"),
    (lambda w: w.orgs.__setitem__(ORG, False), "not active"),
])
async def test_attach_rechecks_the_live_mapping_target_and_freshness(world, trust, mutate, message) -> None:
    text = _batch()
    mutate(world)
    with pytest.raises(Exception, match=message):
        await fn.docs_credential_bindings_attach(text, _evidence(text))
    assert world.tables.rows.get(cb.BINDINGS_TABLE) is None


@pytest.mark.asyncio
async def test_attach_rejects_mapping_changes_and_mismatched_or_expired_evidence(world, trust) -> None:
    text = _batch()
    world.mapping["entity"] = "1000002"
    with pytest.raises(Exception, match="differs from the approved pair"):
        await fn.docs_credential_bindings_attach(text, _evidence(text))
    world.mapping["entity"] = SOURCE_ORG
    world.mapping["updated_at"] = MAPPING_AT + timedelta(days=1)  # remapped and restored
    with pytest.raises(Exception, match="differs from the approved pair"):
        await fn.docs_credential_bindings_attach(text, _evidence(text))
    world.mapping["updated_at"] = MAPPING_AT
    with pytest.raises(Exception, match="does not match this batch"):
        await fn.docs_credential_bindings_attach(text, _evidence(text, batch_digest="0" * 64))
    with pytest.raises(Exception, match="does not match this batch"):
        await fn.docs_credential_bindings_attach(text, _evidence(text, organization_id=OTHER_ORG))
    past = datetime.now(timezone.utc) - timedelta(minutes=5)
    with pytest.raises(Exception, match="validity window"):
        await fn.docs_credential_bindings_attach(text, _evidence(text, expires_at=past))
    assert world.tables.rows.get(cb.BINDINGS_TABLE) is None


@pytest.mark.asyncio
async def test_cross_organization_substitution_is_rejected(world, trust) -> None:
    world.tables.rows["docs-assets"][ASSET]["organization_id"] = OTHER_ORG
    text = _batch()
    with pytest.raises(Exception, match="missing, archived"):
        await fn.docs_credential_bindings_attach(text, _evidence(text))


@pytest.mark.asyncio
async def test_organization_bindings_need_unparented_evidence_and_an_active_org(world, trust, display) -> None:
    text = _batch([_binding(asset_kind="organization", asset_id=ORG)])
    with pytest.raises(Exception, match="unparented evidence"):
        await fn.docs_credential_bindings_attach(text, _evidence(text))
    result = await fn.docs_credential_bindings_attach(text, _evidence(text, crosswalk={ORG: cb.UNPARENTED}))
    assert result["attached"] == 1
    assert await fn.docs_credential_placeholders(ORG, "organization", ORG) == {"credentials": 1, "suppressed": 0}
    world.orgs[ORG] = False
    assert await fn.docs_credential_placeholders(ORG, "organization", ORG) == {"credentials": 0, "suppressed": 1}


# ---- withdrawal, tombstones and display -----------------------------------------------

@pytest.mark.asyncio
async def test_source_deletion_tombstones_bindings_and_recreation_does_not_revive_them(world, trust, display) -> None:
    text = _batch()
    await fn.docs_credential_bindings_attach(text, _evidence(text))
    spec = next(s for s in RESOURCE_SPECS if s.name == "configurations")

    await migration._delete_owned_resource(ORG, spec, PARENT, ASSET)

    row = world.tables.rows[cb.BINDINGS_TABLE][BINDING]
    assert row["state"] == "withdrawn" and row["withdrawn_reason"] == "source_deleted"
    assert ASSET not in world.tables.rows["docs-assets"]

    # Re-import recreates the identical deterministic record and map row.
    world.tables.put("docs-assets", ASSET, {"organization_id": ORG, "flexible_asset_type_id": CONFIGURATION_TYPE_ID,
                                            "source_system": "itglue", "source_id": PARENT})
    world.tables.put("docs-source-map", MAP_ROW, {
        "organization_id": ORG, "source_organization_id": SOURCE_ORG, "resource_type": "configurations",
        "source_id": PARENT, "destination_id": ASSET, "migrated_at": MIGRATED_AT})
    assert await _shown() == {"credentials": 0, "suppressed": 0}

    replay = _batch(batch_id="88888888-8888-4888-8888-888888888888")
    with pytest.raises(Exception, match="withdrawn and cannot be reused"):
        await fn.docs_credential_bindings_attach(replay, _evidence(replay))
    assert world.tables.rows[cb.BINDINGS_TABLE][BINDING]["state"] == "withdrawn"


@pytest.mark.asyncio
@pytest.mark.parametrize("mutate", [
    lambda w: w.mapping.update(entity="1000002"),                                   # remapped
    lambda w: w.mapping.update(updated_at=MAPPING_AT + timedelta(hours=1)),         # remapped and restored
    lambda w: w.mapping.update(raises=True),                                        # unreadable
    lambda w: w.tables.rows["docs-assets"][ASSET].update(archived=True),
    lambda w: w.tables.rows["docs-source-map"][MAP_ROW].update(migrated_at="2026-03-03T00:00:00Z"),
    lambda w: w.tables.rows["docs-source-map"][MAP_ROW].update(source_id="2000099"),
    lambda w: w.tables.rows[cb.BATCHES_TABLE].clear(),                              # no receipt
    lambda w: w.orgs.__setitem__(ORG, False),                                       # organization deactivated
], ids=["remapped", "remap-restored", "unreadable", "archived", "changed-migrated-at", "changed-source-id",
        "no-receipt", "inactive-org"])
async def test_placeholders_are_suppressed_on_any_uncertainty(world, trust, display, mutate) -> None:
    text = _batch()
    await fn.docs_credential_bindings_attach(text, _evidence(text))
    assert await _shown() == {"credentials": 1, "suppressed": 0}
    mutate(world)
    assert await _shown() == {"credentials": 0, "suppressed": 1}


@pytest.mark.asyncio
async def test_placeholders_stay_suppressed_without_a_qualified_continuity_verifier(world, trust) -> None:
    text = _batch()
    await fn.docs_credential_bindings_attach(text, _evidence(text))
    assert await _shown() == {"credentials": 0, "suppressed": 1}


@pytest.mark.asyncio
async def test_placeholder_workflow_locals_exclude_binding_and_batch_ids(world, trust, monkeypatch) -> None:
    """Bifrost can save workflow locals even when the response contains only counts."""
    text = _batch()
    await fn.docs_credential_bindings_attach(text, _evidence(text))
    workflow = fn.docs_credential_placeholders(ORG, "configurations", ASSET)
    get_mapping = fn.integrations.get_mapping
    captured = []

    async def observe_lookup(*args, **kwargs):
        # Mapping lookup runs after the binding rows have been read.
        captured.append(repr(inspect.getcoroutinelocals(workflow)))
        return await get_mapping(*args, **kwargs)

    monkeypatch.setattr(fn.integrations, "get_mapping", observe_lookup)
    assert await workflow == {"credentials": 0, "suppressed": 1}
    assert captured and ASSET in captured[0]
    assert all(BINDING not in snapshot for snapshot in captured)
    assert all(BATCH not in snapshot for snapshot in captured)


@pytest.mark.asyncio
async def test_a_directly_written_row_without_a_receipt_is_never_shown_or_adopted(world, trust, display) -> None:
    world.tables.put(cb.BINDINGS_TABLE, BINDING, {
        **{k: v for k, v in _binding().items() if k != "binding_id"}, "source_organization_id": SOURCE_ORG,
        "mapping_id": MAPPING_ID, "mapping_updated_at": MAPPING_AT.isoformat(), "verified_imported_at": MIGRATED_AT,
        "batch_id": BATCH, "state": "active", "attached_at": "2026-01-01T00:00:00Z",
    })
    assert await _shown() == {"credentials": 0, "suppressed": 1}
    text = _batch()
    with pytest.raises(Exception, match="without its batch receipt"):
        await fn.docs_credential_bindings_attach(text, _evidence(text))


# ---- exposure ------------------------------------------------------------------------

def test_binding_workflows_are_operator_workflows_not_agent_tools() -> None:
    declared = yaml.safe_load((ROOT / ".bifrost/workflows.yaml").read_text())["workflows"]
    entries = [e for e in declared.values() if e["path"] == "functions/credential_bindings.py"]
    assert sorted(e["name"] for e in entries) == [
        "docs_credential_bindings_attach", "docs_credential_crosswalk", "docs_credential_placeholders"]
    for entry in entries:
        assert entry["type"] == "workflow"
        assert entry["access_level"] == "role_based"
        assert entry["role_names"] == ["Bifrost Docs Administrator"]


def test_binding_tables_are_admin_only_and_never_deletable() -> None:
    tables = yaml.safe_load((ROOT / ".bifrost/tables.yaml").read_text())["tables"]
    for name in (cb.BINDINGS_TABLE, cb.BATCHES_TABLE):
        table = next(t for t in tables.values() if t["name"] == name)
        assert [p["name"] for p in table["policies"]] == ["docs_credential_binding_admin"]
        policy = table["policies"][0]
        assert policy["actions"] == ["read", "create", "update"]
        assert policy["when"] == {"or": [
            {"user": "is_platform_admin"},
            {"and": [{"user": "is_provider_org"}, {"call": "has_role", "args": ["Bifrost Docs Administrator"]}]},
        ]}


def test_no_export_search_index_revision_or_agent_path_reads_bindings() -> None:
    allowed = {"modules/credential_bindings.py", "functions/credential_bindings.py", "functions/migration.py"}
    pattern = re.compile(r"credential[-_]binding|docs-credential")
    offenders = []
    for folder in ("functions", "modules", "apps"):
        for path in (ROOT / folder).rglob("*"):
            if path.suffix not in {".py", ".ts", ".tsx", ".js"} or "node_modules" in path.parts:
                continue
            relative = str(path.relative_to(ROOT))
            if relative not in allowed and pattern.search(path.read_text(errors="ignore")):
                offenders.append(relative)
    assert offenders == []
    migration_source = (ROOT / "functions/migration.py").read_text()
    assert migration_source.count("credential_bindings.") == 2  # ASSET_KINDS check and withdrawal only
