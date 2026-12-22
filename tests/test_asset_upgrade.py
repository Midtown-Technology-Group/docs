"""Exercise the actual upgrade against an isolated, paged install."""
import asyncio
from collections import defaultdict
from copy import deepcopy
from types import SimpleNamespace

import pytest
from bifrost import UserError

from functions import navigation, upgrade
from modules import assets, docs_access, docs_secrets


class Install:
    def __init__(self):
        self.rows = defaultdict(dict)
        self.batches = 0

    async def get(self, table, row_id):
        data = self.rows[table].get(row_id)
        return SimpleNamespace(id=row_id, data=deepcopy(data)) if data is not None else None

    async def query(self, table, where=None, limit=100, after_document_id="", document_ids=None,
                    order_by=None, order_dir="asc", **kwargs):
        def matches(data):
            return all(data.get(k) in v["in"] if isinstance(v, dict) else data.get(k) == v
                       for k, v in (where or {}).items())
        items = [key for key, data in self.rows[table].items() if matches(data) and key > after_document_id
                 and (document_ids is None or key in document_ids)]
        items.sort(key=lambda k: self.rows[table][k].get(order_by, "") if order_by else k,
                   reverse=order_dir == "desc")
        return SimpleNamespace(total=len(items), documents=[await self.get(table, key) for key in items[:limit]])

    async def insert(self, table, data, id):
        if id in self.rows[table]:
            raise ValueError("duplicate ID")
        self.rows[table][id] = deepcopy(data)

    async def insert_batch(self, table, documents):
        self.batches += 1
        for item in documents:
            await self.insert(table, **item)

    async def upsert(self, table, row_id, data):
        self.rows[table][row_id] = deepcopy(data)

    async def delete_document(self, table, row_id):
        self.rows[table].pop(row_id, None)

    async def update(self, table, row_id, changes):
        self.rows[table][row_id].update(changes)


@pytest.fixture
def install(monkeypatch):
    store = Install()
    ctx = SimpleNamespace(execution_id="job", organization=SimpleNamespace(is_provider=True))
    monkeypatch.setattr(docs_access, "context", ctx)
    monkeypatch.setattr(upgrade, "context", ctx)
    monkeypatch.setattr(upgrade, "tables", store)
    monkeypatch.setattr(navigation, "tables", store)
    monkeypatch.setattr(assets, "tables", store)
    monkeypatch.setattr(upgrade, "PAGE_SIZE", 2)
    return store


def seed(store):
    for index in range(5):
        store.rows["docs-configurations"][f"config-{index}"] = {
            "organization_id": f"org-{index % 2}", "name": f"Server {index}",
            "source_system": "itglue", "source_id": str(index), "configuration_type_name": "Server",
            "interfaces": [{"address": f"192.0.2.{index}"}], "archived": index == 3,
            "is_enabled": index != 2, "raw": {"unexpected": False},
        }
    store.rows["docs-configurations"]["config-1"]["restricted"] = True
    store.rows["docs-flexible-assets"]["custom"] = {
        "organization_id": "org-1", "name": "Gateway", "flexible_asset_type_id": "firewalls",
        "restricted": True, "traits": {"rules": ["private"]}, "source_system": "bifrost",
    }
    for table in ("docs-attachments", "docs-revisions", "docs-source-map", "docs-relationships",
                  "docs-type-grants", "docs-staff-access"):
        store.rows[table]["ref"] = {"organization_id": "org-1", "record_id": "config-1"}


def test_upgrade_verifies_all_fields_and_preserves_references_and_sealed_values(install):
    seed(install)
    keys = (1, {1: bytes(range(32))})
    secret = {"notes": "test notes"}
    install.rows["docs-flexible-assets"]["custom"].update(
        docs_secrets.encrypt_with(keys, "org-1", "docs-flexible-assets", "custom", secret))
    original = deepcopy(install.rows)
    assert asyncio.run(upgrade.docs_upgrade_status())["total"] == 6
    with pytest.raises(UserError):
        asyncio.run(assets.require_ready())
    result = asyncio.run(upgrade.docs_run_upgrade())
    assert result["state"] == "complete" and result["processed"] == result["total"] == 12
    asyncio.run(assets.require_ready())
    assert install.rows[upgrade.COMPLETIONS_TABLE] == {upgrade.UPGRADE_ID: {"upgrade": upgrade.VERSION}}
    for table, data in original.items():
        assert install.rows[table] == data
    copied = install.rows["docs-assets"]
    assert len(copied) == 6
    for table, kind, _ in upgrade.SOURCES:
        for key, data in original[table].items():
            assert "asset_kind" not in copied[key]
            for field, value in data.items():
                if field in assets.CONFIGURATION_FIELDS and kind == "configurations":
                    assert copied[key]["traits"][field] == value and field not in copied[key]
                else:
                    assert copied[key][field] == value
    assert copied["config-0"]["restricted"] is False
    assert docs_secrets.decrypt_with(keys, "org-1", "docs-flexible-assets", "custom", copied["custom"]) == secret
    copied["custom"]["name"] = "Edited after upgrade"
    asyncio.run(upgrade.docs_run_upgrade())
    assert copied["custom"]["name"] == "Edited after upgrade"
    assert install.batches == 4


def test_progress_survives_refresh_duplicate_clicks_and_retry(install, monkeypatch):
    seed(install)
    original = install.insert_batch

    async def running(_):
        return SimpleNamespace(status="running")

    async def interrupt(table, docs):
        if install.batches == 1:
            status = await upgrade.docs_upgrade_status()
            assert status["state"] == "running" and status["processed"] == 2
            assert not install.rows[upgrade.COMPLETIONS_TABLE]
            assert await upgrade.docs_run_upgrade() == status
            raise RuntimeError("simulated interruption")
        await original(table, docs)

    monkeypatch.setattr(upgrade, "workflows", SimpleNamespace(get=running))
    monkeypatch.setattr(install, "insert_batch", interrupt)
    with pytest.raises(RuntimeError):
        asyncio.run(upgrade.docs_run_upgrade())
    assert asyncio.run(upgrade.docs_upgrade_status())["state"] == "failed"
    with pytest.raises(UserError):
        asyncio.run(assets.require_ready())
    monkeypatch.setattr(install, "insert_batch", original)
    assert asyncio.run(upgrade.docs_run_upgrade())["state"] == "complete"
    assert install.batches == 4


def test_collision_never_overwrites_or_opens_gate(install):
    seed(install)
    install.rows["docs-flexible-assets"]["config-0"] = install.rows["docs-flexible-assets"].pop("custom")
    with pytest.raises(UserError, match="Conflicting"):
        asyncio.run(upgrade.docs_run_upgrade())
    assert install.rows["docs-assets"]["config-0"]["name"] == "Server 0"
    assert asyncio.run(upgrade.docs_upgrade_status())["state"] == "failed"


def test_waiting_users_cannot_start_or_view_progress(install, docs_roles):
    seed(install)
    upgrade.context.organization.is_provider = False
    for is_provider in (False, True):
        if is_provider:
            docs_roles.members["role-admin"].clear()
            upgrade.context.organization.is_provider = True
        status = asyncio.run(upgrade.docs_upgrade_status())
        assert status == {"state": "required", "can_run": False, "phase": "", "processed": 0, "total": 0}
        with pytest.raises(UserError):
            asyncio.run(upgrade.docs_run_upgrade())
    assert not install.rows["docs-upgrades"]


def test_fresh_install_seeds_configuration_type_once(install):
    for _ in range(2):
        assert asyncio.run(upgrade.docs_upgrade_status())["state"] == "complete"
    assert list(install.rows[upgrade.TYPES]) == [assets.CONFIGURATION_TYPE_ID]
    assert not install.batches


def test_interrupted_execution_is_retryable(install, monkeypatch):
    seed(install)
    install.rows["docs-upgrades"]["old"] = dict(upgrade=upgrade.VERSION, attempt="000000000001",
                                                state="running", execution_id="old-job")

    async def stopped(job):
        assert job == "old-job"
        return SimpleNamespace(status="failed")

    monkeypatch.setattr(upgrade, "workflows", SimpleNamespace(get=stopped))
    assert asyncio.run(upgrade.docs_upgrade_status())["state"] == "failed"
    assert asyncio.run(upgrade.docs_run_upgrade())["state"] == "complete"


@pytest.mark.asyncio
async def test_migrated_records_enforce_logical_grants_and_tenant_boundaries(install, docs_grants, docs_roles, monkeypatch):
    from functions import revisions

    seed(install)
    await upgrade.docs_run_upgrade()
    monkeypatch.setattr(revisions, "tables", install)
    monkeypatch.setattr(revisions, "context", upgrade.context)
    upgrade.context.organization.is_provider = False
    upgrade.context.org_id = "org-1"
    docs_grants.type_keys = ["firewalls"]
    get = revisions._authorized_record
    assert (await get("flexible-assets", "custom", write=False))[0] == "custom"
    with pytest.raises(UserError):
        await get("flexible-assets", "config-1", write=False)
    docs_grants.type_keys = [assets.CONFIGURATION_TYPE_ID]
    assert (await get("flexible-assets", "config-1", write=False))[0] == "config-1"
    with pytest.raises(UserError):
        await get("flexible-assets", "config-0", write=False)
    with pytest.raises(UserError):
        await get("flexible-assets", "custom", write=False)
    docs_roles.members["role-admin"].clear()
    with pytest.raises(UserError, match="restricted"):
        await get("flexible-assets", "config-1", write=True)


@pytest.mark.parametrize("table,data", [
    ("docs-migration-runs", {"status": "running"}),
    ("docs-migration-runs", {"status": "completed", "recovery": {"status": "waiting"}}),
    ("docs-record-writes", {"kind": "configurations", "purpose": "pending"}),
])
def test_writers_block_cutover_until_settled(install, table, data):
    install.rows[table]["work"] = data
    assert asyncio.run(upgrade.docs_upgrade_status())["state"] == "required"
    assert not install.rows["docs-upgrades"]
    seed(install)
    with pytest.raises(UserError):
        asyncio.run(upgrade.docs_run_upgrade())
    assert not install.rows["docs-assets"]
    install.rows[table].clear()
    assert asyncio.run(upgrade.docs_run_upgrade())["state"] == "complete"


@pytest.mark.parametrize("field", ["asset_kind", "flexible_asset_type_id"])
def test_conflicting_legacy_type_is_not_silently_replaced(install, field):
    seed(install)
    install.rows["docs-configurations"]["config-0"][field] = "legacy-type"
    with pytest.raises(UserError, match="Conflicting asset type"):
        asyncio.run(upgrade.docs_run_upgrade())
    assert not asyncio.run(assets.is_ready())
    assert not install.rows["docs-assets"]


@pytest.mark.asyncio
async def test_first_visit_by_reader_seeds_once_without_an_upgrade_or_edit_privileges(install, docs_roles):
    docs_roles.members["role-admin"].clear()
    docs_roles.members["role-editor"].clear()
    docs_roles.members["role-reader"].add("user-1")
    upgrade.context.organization.is_provider = False
    assert (await upgrade.docs_upgrade_status())["state"] == "complete"
    assert len(install.rows["docs-upgrades"]) == 1
    assert install.rows[upgrade.COMPLETIONS_TABLE] == {upgrade.UPGRADE_ID: {"upgrade": upgrade.VERSION}}
    assert "builtin_kind" not in install.rows[upgrade.TYPES][assets.CONFIGURATION_TYPE_ID]
    layout = await navigation.docs_navigation()
    assert [s["name"] for s in layout["sections"]] == ["Core", "Custom Assets"]
    assert not layout["can_edit"]
    with pytest.raises(UserError):
        await navigation.docs_save_navigation([], [])
    with pytest.raises(UserError):
        await upgrade.docs_run_upgrade()


@pytest.mark.asyncio
async def test_reader_backfills_only_verified_legacy_completion(install, docs_roles):
    docs_roles.members["role-admin"].clear()
    docs_roles.members["role-editor"].clear()
    docs_roles.members["role-reader"].add("user-1")
    upgrade.context.organization.is_provider = False
    seed(install)
    assert (await upgrade.docs_upgrade_status())["state"] == "required"
    assert not install.rows[upgrade.COMPLETIONS_TABLE]
    completed = {"upgrade": upgrade.VERSION, "state": "complete", "execution_id": "private", "total": 12}
    install.rows[upgrade.UPGRADES_TABLE][upgrade.UPGRADE_ID] = completed.copy()

    for _ in range(2):
        status = await upgrade.docs_upgrade_status()
        assert status == {"state": "complete", "can_run": False, "phase": "", "processed": 0, "total": 0}
    assert install.rows[upgrade.COMPLETIONS_TABLE] == {upgrade.UPGRADE_ID: {"upgrade": upgrade.VERSION}}
    assert install.rows[upgrade.UPGRADES_TABLE][upgrade.UPGRADE_ID] == completed


@pytest.mark.asyncio
async def test_marker_retry_does_not_repeat_verified_upgrade(install, monkeypatch):
    seed(install)
    insert = install.insert

    async def fail_publication(table, data, id):
        if table == upgrade.COMPLETIONS_TABLE:
            raise OSError("marker write failed")
        await insert(table, data, id)

    monkeypatch.setattr(install, "insert", fail_publication)
    with pytest.raises(OSError, match="marker write failed"):
        await upgrade.docs_run_upgrade()
    assert await assets.is_ready()
    assert not install.rows[upgrade.COMPLETIONS_TABLE]
    batches = install.batches

    monkeypatch.setattr(install, "insert", insert)
    assert (await upgrade.docs_upgrade_status())["state"] == "complete"
    assert install.rows[upgrade.COMPLETIONS_TABLE] == {upgrade.UPGRADE_ID: {"upgrade": upgrade.VERSION}}
    assert install.batches == batches


@pytest.mark.asyncio
async def test_layout_and_type_deletion_are_not_reversed_on_reopen(install):
    seed(install)
    install.rows[upgrade.TYPES]["firewalls"] = {"name": "Firewalls"}
    await upgrade.docs_run_upgrade()
    layout = await navigation.docs_navigation()
    config = f"asset:{assets.CONFIGURATION_TYPE_ID}"
    assert layout["sections"][0]["items"][3] == config
    assert layout["sections"][1]["items"] == ["asset:firewalls"]
    edited = [{"id": "custom", "name": "Infrastructure", "items": [config, "documents"]}]
    await navigation.docs_save_navigation(edited, ["passwords", "asset:firewalls"])
    assert (await navigation.docs_navigation())["sections"] == edited
    with pytest.raises(UserError):
        await navigation.docs_save_navigation(edited, [config])
    await navigation.docs_save_navigation([], [config, "asset:firewalls", "documents"])
    await upgrade.docs_upgrade_status()
    assert (await navigation.docs_navigation())["sections"] == []
    assert (await navigation.docs_navigation())["default_section_id"] == ""


@pytest.mark.asyncio
async def test_deleted_seed_type_is_not_recreated(install):
    await upgrade.docs_upgrade_status()
    await install.delete_document(upgrade.TYPES, assets.CONFIGURATION_TYPE_ID)
    await upgrade.docs_upgrade_status()
    assert not install.rows[upgrade.TYPES]


@pytest.mark.asyncio
async def test_migrates_grants_links_files_and_revision_values_and_retries_safely(install):
    seed(install)
    grants = install.rows[docs_access.GRANTS_TABLE]
    for principal, key in [("customer", "configurations"), ("custom-only", docs_access.ALL_ASSETS)]:
        grants[principal] = dict(organization_id="org-1", principal_kind="user", principal_id=principal, type_key=key)
    staff = install.rows[docs_access.STAFF_TABLE]
    staff["old"] = dict(organization_id="provider", user_id="a", kind="type", value="configurations")
    install.rows["docs-revisions"]["r"] = dict(kind="configurations", record_id="config-1", values={"hostname": "old"})
    install.rows["docs-relationships"]["link"] = dict(source_type="configurations", target_type="configurations")
    install.rows["docs-attachments"]["f"] = dict(organization_id="org-1", parent_type="configurations", parent_id="config-1",
                                                 storage_path="org-1/bifrost/configurations/config-1/file")
    await upgrade.docs_run_upgrade()
    async def ignore(**patch):
        pass

    tracker = upgrade._Progress(ignore)
    await upgrade._grants({"firewalls", assets.CONFIGURATION_TYPE_ID}, tracker)
    await upgrade._references(tracker)
    assert {row["principal_id"]: row["type_key"] for row in grants.values() if "principal_id" in row} == {
        "customer": assets.CONFIGURATION_TYPE_ID, "custom-only": "firewalls",
    }
    assert {row.get("value") for row in staff.values() if row.get("kind") == "type"} == {assets.CONFIGURATION_TYPE_ID}
    assert install.rows["docs-revisions"]["r"]["values"] == {"traits": {"hostname": "old"}, "flexible_asset_type_id": assets.CONFIGURATION_TYPE_ID}
    assert set(install.rows["docs-relationships"]["link"].values()) == {"flexible_assets"}
    file = install.rows["docs-attachments"]["f"]
    assert file["parent_type"] == "flexible_assets" and file["flexible_asset_type_id"] == assets.CONFIGURATION_TYPE_ID
    assert file["storage_path"] == "org-1/bifrost/configurations/config-1/file"


@pytest.mark.asyncio
async def test_live_progress_counts_both_link_ends_attachments_and_expanded_grants(install, monkeypatch):
    seed(install)
    install.rows[upgrade.TYPES]["second"] = {"name": "Second"}
    install.rows["docs-revisions"]["r"] = dict(kind="configurations", values={"hostname": "old"})
    install.rows["docs-relationships"]["link"] = dict(source_type="configurations", target_type="configurations")
    install.rows["docs-attachments"]["orphan"] = dict(parent_type="configurations", parent_id="missing")
    install.rows[docs_access.GRANTS_TABLE]["old"] = dict(
        organization_id="org-1", principal_kind="user", principal_id="u", type_key=docs_access.ALL_ASSETS)
    install.rows[docs_access.STAFF_TABLE]["old"] = dict(
        organization_id="provider", user_id="a", kind="type", value="configurations")
    clock = iter(range(100))
    monkeypatch.setattr(upgrade, "monotonic", lambda: next(clock))
    original = install.update
    counts = defaultdict(list)

    async def running(_):
        return SimpleNamespace(status="running")

    async def update(table, row_id, changes):
        await original(table, row_id, changes)
        if table == assets.UPGRADES_TABLE and "step_processed" in changes:
            status = await upgrade.docs_upgrade_status()
            if status["step_total"]:
                counts[status["step"]].append((status["step_processed"], status["step_total"]))

    monkeypatch.setattr(upgrade, "workflows", SimpleNamespace(get=running))
    monkeypatch.setattr(install, "update", update)
    assert (await upgrade.docs_run_upgrade())["state"] == "complete"
    assert list(counts) == list(range(1, 8))
    assert counts[1][-1] == counts[7][-1] == (6, 6)
    assert counts[2][-1] == counts[4][-1] == counts[6][-1] == (1, 1)
    assert counts[3] == counts[5] == [(0, 2), (1, 2), (2, 2)]
