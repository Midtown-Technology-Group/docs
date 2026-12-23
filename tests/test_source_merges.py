"""One Bifrost organization importing its own IT Glue organization and others merged into it."""

import asyncio
import uuid
from types import SimpleNamespace

import pytest

from functions import migration, source_merges
from modules import source_orgs
from modules.itglue_api import ITGlueError
from modules.migration_core import RESOURCE_SPECS, migration_item_id, source_map_id, stable_id

CLINIC, ABSORBED, OTHER = "org-clinic", "org-absorbed", "org-other"
SPECS = {spec.name: spec for spec in RESOURCE_SPECS}


class FakeTables:
    def __init__(self) -> None:
        self.rows: dict[str, dict[str, dict]] = {}

    def put(self, table, row_id, data):
        self.rows.setdefault(table, {})[row_id] = dict(data)

    async def get(self, table, row_id, **_):
        data = self.rows.get(table, {}).get(row_id)
        return None if data is None else SimpleNamespace(id=row_id, data=dict(data))

    async def query(self, table, where=None, limit=100, offset=0, **_):
        found = [SimpleNamespace(id=row_id, data=dict(data)) for row_id, data in sorted(self.rows.get(table, {}).items())
                 if all(data.get(key) == value for key, value in (where or {}).items())]
        return SimpleNamespace(documents=found[offset:offset + limit])

    async def count(self, table, where=None):
        return len((await self.query(table, where, limit=10_000)).documents)

    async def upsert(self, table, row_id, data):
        self.put(table, row_id, data)

    async def insert(self, table, data):
        self.put(table, str(uuid.uuid4()), data)

    async def update(self, table, row_id, data):
        self.rows[table][row_id].update(data)

    async def delete_document(self, table, row_id):
        self.rows.get(table, {}).pop(row_id, None)


class FakeClient:
    missing: set[str] = set()

    def __init__(self, *_, **__):
        self.paths: list[str] = []

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_):
        return None

    async def get_document(self, path, **_):
        self.paths.append(path)
        if path in self.missing:
            raise ITGlueError("not found", status_code=404)
        source_id = path.rsplit("/", 1)[-1]
        return {"data": {"id": source_id, "type": "organizations", "attributes": {"name": f"Source {source_id}"}}}


@pytest.fixture
def world(monkeypatch):
    tables = FakeTables()
    mappings = [
        SimpleNamespace(organization_id=CLINIC, entity_id="1", entity_name="Clinic"),
        SimpleNamespace(organization_id=ABSORBED, entity_id="2", entity_name="Absorbed"),
        SimpleNamespace(organization_id=OTHER, entity_id="3", entity_name="Other"),
    ]

    async def list_mappings(*_, **__):
        return mappings

    async def get(_name, scope):
        found = next((item for item in mappings if item.organization_id == scope), None)
        return found and SimpleNamespace(entity_id=found.entity_id, config={"api_key": "fake"})

    integrations = SimpleNamespace(list_mappings=list_mappings, get=get)
    for module in (migration, source_merges):
        monkeypatch.setattr(module, "tables", tables)
        monkeypatch.setattr(module, "integrations", integrations)
        monkeypatch.setattr(module, "ITGlueClient", FakeClient)
    monkeypatch.setattr(migration.credential_bindings, "tables", tables)
    monkeypatch.setattr(migration.context, "is_platform_admin", True, raising=False)
    monkeypatch.setattr(FakeClient, "missing", set())
    return SimpleNamespace(tables=tables, mappings=mappings)


def merge(world, source="2", target=CLINIC):
    world.tables.put(source_orgs.MERGES_TABLE, source, {
        "organization_id": target, "source_organization_id": source, "source_organization_name": f"Source {source}",
    })


def saved(world, target, source_org, kind, source_id):
    destination = stable_id(target, kind, source_id)
    world.tables.put(SPECS[kind].table, destination, {"organization_id": target, "source_system": "itglue", "source_id": source_id})
    world.tables.put(migration.MAP_TABLE, source_map_id(target, kind, source_id), {
        "organization_id": target, "source_organization_id": source_org, "resource_type": kind,
        "source_id": source_id, "destination_id": destination,
    })
    return destination


def resolve(*organizations):
    return asyncio.run(migration._resolve_organization_mappings({"bifrost_organization_ids": list(organizations)}))


def test_a_merged_source_imports_after_the_organizations_own_and_not_into_its_former_one(world):
    merge(world)
    assert resolve(CLINIC) == [("1", CLINIC), ("2", CLINIC)]
    assert sorted(resolve()) == [("1", CLINIC), ("2", CLINIC), ("3", OTHER)]
    names = {row["source_id"]: row["source_organization_name"] for row in world.tables.rows[migration.MAP_TABLE].values()}
    assert names == {"1": "Clinic", "2": "Source 2", "3": "Other"}
    with pytest.raises(migration.UserError, match="import into another organization"):
        resolve(ABSORBED)


def test_without_a_merge_every_organization_keeps_its_own_source(world):
    assert resolve() == [("1", CLINIC), ("2", ABSORBED), ("3", OTHER)]


def test_a_merge_keeps_both_sources_and_removing_it_removes_only_the_merged_records(world):
    own, merged = saved(world, CLINIC, "1", "locations", "11"), saved(world, CLINIC, "2", "locations", "22")
    merge(world)
    resolve(CLINIC)
    resolve(CLINIC)
    assert set(world.tables.rows["docs-locations"]) == {own, merged}

    asyncio.run(source_merges.docs_migration_unmerge_source("2"))
    assert set(world.tables.rows["docs-locations"]) == {own, merged}  # the next import applies it
    assert resolve(CLINIC) == [("1", CLINIC)]
    assert set(world.tables.rows["docs-locations"]) == {own}


def test_a_pending_folder_deletion_is_never_checked_under_the_other_sources_path(world):
    """The folder still exists in source 2; source 1's path for it returns 404."""
    merge(world)
    folder = saved(world, CLINIC, "2", "document_folders", "50")
    world.tables.put(migration.ITEMS_TABLE, migration_item_id("run", CLINIC, "document_folders", "50"), {
        "run_id": "run", "organization_id": CLINIC, "source_organization_id": "2", "resource_type": "document_folders",
        "source_id": "50", "destination_id": folder, "status": "delete_pending",
    })
    FakeClient.missing = {"/organizations/1/relationships/document_folders/50"}
    result = asyncio.run(migration._reconcile_resource(FakeClient(), "run", "1", CLINIC, SPECS["document_folders"]))
    assert result["deleted"] == 0 and folder in world.tables.rows[SPECS["document_folders"].table]


def test_records_from_both_sources_can_link_to_each_other(world):
    merge(world)
    destination = saved(world, CLINIC, "2", "documents", "70")

    async def link():
        return await migration._resolve_related_target_destination(CLINIC, "1", "documents", "70", {})

    assert asyncio.run(link()) == destination
    world.tables.rows[source_orgs.MERGES_TABLE].clear()
    assert asyncio.run(link()) is None


@pytest.mark.parametrize("source,target,merged,expected", [
    ("1", CLINIC, False, True), ("2", CLINIC, False, False), ("2", ABSORBED, False, True),
    ("1", CLINIC, True, True), ("2", CLINIC, True, True), ("2", ABSORBED, True, False), ("3", CLINIC, True, False),
])
def test_a_source_is_current_only_for_the_one_place_it_imports_into(world, source, target, merged, expected):
    if merged:
        merge(world)
    own = next(item.entity_id for item in world.mappings if item.organization_id == target)
    assert asyncio.run(source_orgs.is_current_source(world.tables, own, target, source)) is expected


def test_preflight_lists_a_merged_source_with_its_destination(world, monkeypatch):
    async def organizations():
        return [SimpleNamespace(id=item.organization_id, name=item.entity_name) for item in world.mappings]

    monkeypatch.setattr(migration, "organizations", SimpleNamespace(list=organizations))
    merge(world)
    listed = {item["bifrost_organization_id"]: item for item in asyncio.run(migration.docs_migration_preflight())["organizations"]}
    assert set(listed) == {CLINIC, OTHER}
    assert listed[CLINIC]["merged_itglue_organizations"] == [{"id": "2", "name": "Source 2"}]
    assert listed[OTHER]["merged_itglue_organizations"] == []


def test_an_operator_can_merge_a_source_once(world):
    result = asyncio.run(source_merges.docs_migration_merge_source("2", CLINIC))
    assert result == {"organization_id": CLINIC, "source_organization_id": "2", "source_organization_name": "Source 2", "changed": True}
    assert asyncio.run(source_merges.docs_migration_merge_source("2", CLINIC))["changed"] is False
    assert [row["event_type"] for row in world.tables.rows[migration.AUDIT_TABLE].values()] == ["migration.source_merged"]
    assert resolve(CLINIC) == [("1", CLINIC), ("2", CLINIC)]


@pytest.mark.parametrize("prepare,source,target,message", [
    (None, "1", CLINIC, "already the organization's own"),
    (None, "2", "org-unmapped", "needs its own IT Glue mapping"),
    (None, "abc", CLINIC, "are required"),
    (lambda world: merge(world, "2", OTHER), "2", CLINIC, "different organization"),
    (lambda world: merge(world, "2", OTHER), "9", ABSORBED, "merged into another organization itself"),
    (lambda world: merge(world, "9", ABSORBED), "2", CLINIC, "Move them first"),
    (lambda world: resolve(ABSORBED), "2", CLINIC, "already imported into another organization"),
    (lambda world: world.tables.put(migration.RUNS_TABLE, "run", {"status": "running"}), "2", CLINIC, "active migration"),
    (lambda world: setattr(FakeClient, "missing", {"/organizations/2"}), "2", CLINIC, "no organization with that ID"),
])
def test_a_merge_that_would_be_ambiguous_or_orphan_records_is_refused(world, prepare, source, target, message):
    if prepare:
        prepare(world)
    before = dict(world.tables.rows.get(source_orgs.MERGES_TABLE, {}))
    with pytest.raises(migration.UserError, match=message):
        asyncio.run(source_merges.docs_migration_merge_source(source, target))
    assert world.tables.rows.get(source_orgs.MERGES_TABLE, {}) == before


def test_merging_requires_a_provider_operator(world, monkeypatch):
    monkeypatch.setattr(migration.docs_access, "caller_is_provider", lambda *_: False)
    for call in (source_merges.docs_migration_merge_source("2", CLINIC), source_merges.docs_migration_unmerge_source("2")):
        with pytest.raises(migration.UserError, match="provider or platform"):
            asyncio.run(call)


def test_an_invalid_merge_row_stops_the_import(world):
    world.tables.put(source_orgs.MERGES_TABLE, "2", {"organization_id": "", "source_organization_id": "2"})
    with pytest.raises(migration.UserError, match="invalid"):
        resolve(CLINIC)
