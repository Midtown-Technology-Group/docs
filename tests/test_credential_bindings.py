"""Bifrost Vault credential bindings (Vault ADR-0008, contract v1). Synthetic fixtures only."""

from __future__ import annotations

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
BINDING = "22222222-2222-4222-8222-222222222222"
BINDING_2 = "55555555-5555-4555-8555-555555555555"
MIGRATED_AT = "2026-01-01T00:00:00Z"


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
    mapping = {"entity": SOURCE_ORG, "raises": False}
    live_orgs = {ORG, OTHER_ORG}
    deleted_orgs: set[str] = set()

    async def get_integration(name, scope):
        if mapping["raises"]:
            raise RuntimeError("integration unavailable")
        return SimpleNamespace(entity_id=mapping["entity"]) if scope in live_orgs else None

    async def get_org(org_id):
        if org_id not in live_orgs or org_id in deleted_orgs:
            raise RuntimeError("missing")
        return SimpleNamespace(id=org_id)

    async def admin(*args, **kwargs):
        return None

    monkeypatch.setattr(cb, "tables", tables)
    monkeypatch.setattr(fn, "tables", tables)
    monkeypatch.setattr(migration, "tables", tables)
    monkeypatch.setattr(fn.integrations, "get", get_integration)
    monkeypatch.setattr(fn.organizations, "get", get_org)
    monkeypatch.setattr(fn, "require_provider_admin", admin)

    tables.put("docs-source-map", source_map_id(ORG, "configurations", PARENT), {
        "organization_id": ORG, "source_organization_id": SOURCE_ORG, "source_organization_name": None,
        "resource_type": "configurations", "source_id": PARENT, "destination_id": ASSET,
        "source_updated_at": MIGRATED_AT, "source_fingerprint": "sha256:synthetic", "migrated_at": MIGRATED_AT,
    })
    tables.put("docs-assets", ASSET, {
        "organization_id": ORG, "flexible_asset_type_id": CONFIGURATION_TYPE_ID, "archived": False,
        "source_system": "itglue", "source_id": PARENT,
    })
    return SimpleNamespace(tables=tables, mapping=mapping, live_orgs=live_orgs, deleted_orgs=deleted_orgs)


def _evidence(batch_text: str, **overrides) -> cb.Provenance:
    parsed = cb.parse_batch(batch_text)
    now = datetime.now(timezone.utc)
    values = dict(batch_digest=parsed.digest, organization_id=parsed.organization_id,
                  source_organization_id=SOURCE_ORG, issued_at=now - timedelta(minutes=1),
                  expires_at=now + timedelta(minutes=10), crosswalk={ASSET: MIGRATED_AT})
    values.update(overrides)
    return cb.Provenance(**values)


@pytest.fixture
def trust(monkeypatch):
    """A synthetic verifier: the provenance argument carries the evidence to return."""
    def verify(batch_text, batch, provenance):
        return provenance
    monkeypatch.setattr(cb, "verify_provenance", verify)


# ---- contract shape -----------------------------------------------------------------

def test_the_adr_sample_ids_recompute_exactly() -> None:
    assert cb.expected_asset_id(ORG, "configurations", PARENT) == ASSET
    assert stable_id(ORG, "configurations", PARENT) == ASSET


def test_the_adr_sample_batch_parses() -> None:
    parsed = cb.parse_batch(_batch())
    assert parsed.batch_id == BATCH and parsed.organization_id == ORG
    assert [b.as_dict() for b in parsed.bindings] == [_binding()]
    assert parsed.digest == cb.parse_batch(_batch()).digest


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


def test_a_parsed_object_is_not_accepted_in_place_of_the_exact_text() -> None:
    with pytest.raises(cb.BindingError, match="exact JSON text"):
        cb.parse_batch(json.loads(_batch()))


# ---- crosswalk -----------------------------------------------------------------------

@pytest.mark.asyncio
async def test_crosswalk_projects_only_live_consistent_parents(world) -> None:
    t = world.tables
    held_parent = "2000003"
    archived = stable_id(ORG, "documents", held_parent)
    t.put("docs-source-map", "m-archived", {"organization_id": ORG, "source_organization_id": SOURCE_ORG,
          "resource_type": "documents", "source_id": held_parent, "destination_id": archived, "migrated_at": MIGRATED_AT})
    t.put("docs-documents", archived, {"organization_id": ORG, "archived": True})
    wrong_kind = stable_id(ORG, "flexible_assets", "2000004")
    t.put("docs-source-map", "m-kind", {"organization_id": ORG, "source_organization_id": SOURCE_ORG,
          "resource_type": "flexible_assets", "source_id": "2000004", "destination_id": wrong_kind, "migrated_at": MIGRATED_AT})
    t.put("docs-assets", wrong_kind, {"organization_id": ORG, "flexible_asset_type_id": CONFIGURATION_TYPE_ID})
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
    assert result["held"] == {"mapping_mismatch": 1, "inconsistent_id": 1, "not_live": 2}
    assert "fingerprint" not in json.dumps(result)


# ---- attach --------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_attach_fails_closed_until_provenance_is_qualified(world) -> None:
    with pytest.raises(Exception, match="provenance is not qualified"):
        await fn.docs_credential_bindings_attach(_batch(), {"anything": "at all"})
    assert world.tables.rows.get(cb.BINDINGS_TABLE) is None
    assert world.tables.rows.get(cb.BATCHES_TABLE) is None


@pytest.mark.asyncio
async def test_attach_then_replay_and_rebinding_are_no_ops(world, trust) -> None:
    text = _batch()
    first = await fn.docs_credential_bindings_attach(text, _evidence(text))
    assert first == {"batch_id": BATCH, "status": "applied", "attached": 1, "unchanged": 0}
    row = world.tables.rows[cb.BINDINGS_TABLE][BINDING]
    assert row["state"] == "active" and row["asset_id"] == ASSET and row["source_organization_id"] == SOURCE_ORG
    assert set(row) == {"organization_id", "asset_kind", "asset_id", "purpose", "source_organization_id",
                        "batch_id", "state", "attached_at"}
    attached_at = row["attached_at"]

    replay = await fn.docs_credential_bindings_attach(text, _evidence(text))
    assert replay["status"] == "already_applied"

    again = _batch(batch_id="66666666-6666-4666-8666-666666666666")
    result = await fn.docs_credential_bindings_attach(again, _evidence(again))
    assert result["attached"] == 0 and result["unchanged"] == 1
    assert world.tables.rows[cb.BINDINGS_TABLE][BINDING]["attached_at"] == attached_at


@pytest.mark.asyncio
async def test_reused_batch_id_with_changed_content_is_rejected(world, trust) -> None:
    text = _batch()
    await fn.docs_credential_bindings_attach(text, _evidence(text))
    changed = _batch([_binding(binding_id=BINDING_2)])
    with pytest.raises(Exception, match="already used with different content"):
        await fn.docs_credential_bindings_attach(changed, _evidence(changed))
    assert set(world.tables.rows[cb.BINDINGS_TABLE]) == {BINDING}


@pytest.mark.asyncio
async def test_a_bad_binding_rejects_the_whole_batch_before_any_write(world, trust) -> None:
    text = _batch()
    await fn.docs_credential_bindings_attach(text, _evidence(text))
    other_asset = stable_id(ORG, "documents", "2000009")
    mixed = _batch([
        _binding(binding_id=BINDING_2),
        _binding(asset_kind="documents", asset_id=other_asset),  # BINDING reused for a different tuple
    ], batch_id="77777777-7777-4777-8777-777777777777")
    with pytest.raises(Exception, match="different record"):
        await fn.docs_credential_bindings_attach(mixed, _evidence(mixed))
    assert set(world.tables.rows[cb.BINDINGS_TABLE]) == {BINDING}
    assert "77777777-7777-4777-8777-777777777777" not in world.tables.rows[cb.BATCHES_TABLE]


@pytest.mark.asyncio
async def test_distinct_bindings_on_one_record_never_overwrite_each_other(world, trust) -> None:
    text = _batch([_binding(), _binding(binding_id=BINDING_2)])
    result = await fn.docs_credential_bindings_attach(text, _evidence(text))
    assert result["attached"] == 2
    assert set(world.tables.rows[cb.BINDINGS_TABLE]) == {BINDING, BINDING_2}
    assert await fn.docs_credential_placeholders(ORG, "configurations", ASSET) == {"credentials": 2, "suppressed": 0}


@pytest.mark.asyncio
@pytest.mark.parametrize("mutate, message", [
    (lambda w, e: (e, w.tables.rows["docs-source-map"][source_map_id(ORG, "configurations", PARENT)].update(migrated_at="2026-02-02T00:00:00Z"))[0],
     "changed since Vault verified"),
    (lambda w, e: (e, w.tables.rows["docs-assets"][ASSET].update(archived=True))[0], "archived"),
    (lambda w, e: (e, w.tables.rows["docs-assets"][ASSET].update(flexible_asset_type_id="type-9"))[0], "different kind"),
    (lambda w, e: (e, w.tables.rows["docs-source-map"][source_map_id(ORG, "configurations", PARENT)].update(source_organization_id="1000002"))[0],
     "different source organization"),
    (lambda w, e: (e, w.tables.rows["docs-source-map"].clear())[0], "no unique live source mapping"),
])
async def test_attach_rechecks_the_live_mapping_target_and_freshness(world, trust, mutate, message) -> None:
    text = _batch()
    evidence = mutate(world, _evidence(text))
    with pytest.raises(Exception, match=message):
        await fn.docs_credential_bindings_attach(text, evidence)
    assert world.tables.rows.get(cb.BINDINGS_TABLE) is None


@pytest.mark.asyncio
async def test_attach_rejects_a_changed_org_mapping_and_mismatched_or_expired_evidence(world, trust) -> None:
    text = _batch()
    world.mapping["entity"] = "1000002"
    with pytest.raises(Exception, match="differs from the approved pair"):
        await fn.docs_credential_bindings_attach(text, _evidence(text))
    world.mapping["entity"] = SOURCE_ORG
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
    # The record exists, but in another organization: no map row in the batch's organization.
    world.tables.rows["docs-assets"][ASSET]["organization_id"] = OTHER_ORG
    text = _batch()
    with pytest.raises(Exception, match="missing, archived or of a different kind"):
        await fn.docs_credential_bindings_attach(text, _evidence(text))


@pytest.mark.asyncio
async def test_organization_bindings_need_unparented_evidence_and_a_live_org(world, trust) -> None:
    text = _batch([_binding(asset_kind="organization", asset_id=ORG)])
    with pytest.raises(Exception, match="unparented evidence"):
        await fn.docs_credential_bindings_attach(text, _evidence(text))
    world.deleted_orgs.add(ORG)
    with pytest.raises(Exception, match="organization is not live"):
        await fn.docs_credential_bindings_attach(text, _evidence(text, crosswalk={ORG: cb.UNPARENTED}))
    world.deleted_orgs.clear()
    result = await fn.docs_credential_bindings_attach(text, _evidence(text, crosswalk={ORG: cb.UNPARENTED}))
    assert result["attached"] == 1
    assert await fn.docs_credential_placeholders(ORG, "organization", ORG) == {"credentials": 1, "suppressed": 0}


# ---- withdrawal, tombstones and display -----------------------------------------------

@pytest.mark.asyncio
async def test_source_deletion_tombstones_bindings_and_recreation_does_not_revive_them(world, trust) -> None:
    text = _batch()
    await fn.docs_credential_bindings_attach(text, _evidence(text))
    spec = next(s for s in RESOURCE_SPECS if s.name == "configurations")

    await migration._delete_owned_resource(ORG, spec, PARENT, ASSET)

    row = world.tables.rows[cb.BINDINGS_TABLE][BINDING]
    assert row["state"] == "withdrawn" and row["withdrawn_reason"] == "source_deleted"
    assert ASSET not in world.tables.rows["docs-assets"]

    # Re-import recreates the identical deterministic record and map row.
    world.tables.put("docs-assets", ASSET, {"organization_id": ORG, "flexible_asset_type_id": CONFIGURATION_TYPE_ID})
    world.tables.put("docs-source-map", source_map_id(ORG, "configurations", PARENT), {
        "organization_id": ORG, "source_organization_id": SOURCE_ORG, "resource_type": "configurations",
        "source_id": PARENT, "destination_id": ASSET, "migrated_at": MIGRATED_AT})
    assert await fn.docs_credential_placeholders(ORG, "configurations", ASSET) == {"credentials": 0, "suppressed": 0}

    replay = _batch(batch_id="88888888-8888-4888-8888-888888888888")
    with pytest.raises(Exception, match="withdrawn and cannot be reused"):
        await fn.docs_credential_bindings_attach(replay, _evidence(replay))
    assert world.tables.rows[cb.BINDINGS_TABLE][BINDING]["state"] == "withdrawn"


@pytest.mark.asyncio
async def test_placeholders_are_suppressed_on_any_uncertainty(world, trust) -> None:
    text = _batch()
    await fn.docs_credential_bindings_attach(text, _evidence(text))
    assert await fn.docs_credential_placeholders(ORG, "configurations", ASSET) == {"credentials": 1, "suppressed": 0}

    world.mapping["entity"] = "1000002"  # remapped
    assert await fn.docs_credential_placeholders(ORG, "configurations", ASSET) == {"credentials": 0, "suppressed": 1}
    world.mapping["entity"] = SOURCE_ORG

    world.mapping["raises"] = True  # mapping unreadable
    assert await fn.docs_credential_placeholders(ORG, "configurations", ASSET) == {"credentials": 0, "suppressed": 1}
    world.mapping["raises"] = False

    world.tables.rows["docs-assets"][ASSET]["archived"] = True
    assert await fn.docs_credential_placeholders(ORG, "configurations", ASSET) == {"credentials": 0, "suppressed": 1}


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


def test_binding_tables_are_admin_only() -> None:
    tables = yaml.safe_load((ROOT / ".bifrost/tables.yaml").read_text())["tables"]
    for name in (cb.BINDINGS_TABLE, cb.BATCHES_TABLE):
        table = next(t for t in tables.values() if t["name"] == name)
        assert [p["name"] for p in table["policies"]] == ["docs_credential_binding_admin"]
        assert table["policies"][0]["when"] == {"or": [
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
