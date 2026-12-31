"""Mandatory, installation-wide asset cutover. Retain both source tables for recovery."""
from __future__ import annotations

from time import monotonic
from uuid import UUID, uuid5

from bifrost import UserError, context, workflow, workflows

from modules.record_tables import tables
from functions import export_recovery, migration, navigation
from modules import docs_access
from modules.assets import ASSETS_TABLE, CONFIGURATION_TYPE_ID, UPGRADE_ID, UPGRADES_TABLE, VERSION, asset_fields, is_ready
from modules.migration_core import stable_id

SOURCES = (
    ("docs-configurations", "configurations", "Copying configurations"),
    ("docs-flexible-assets", "flexible-assets", "Copying custom assets"),
)
COMPLETIONS_TABLE = "docs-upgrade-completions"
PAGE_SIZE = 200
TYPES = "docs-flexible-asset-types"
SEED_TYPE = {
    "name": "Configurations", "icon": "Server", "active": True,
    "source_system": "bifrost", "source_id": "configurations",
    "organization_id": None,
    "fields": [
        {"key": key, "name": name, "type": field_type, "required": False, "options": None, "default_value": None,
         "show_in_list": key in {"configuration_type_name", "configuration_status_name", "manufacturer_name", "primary_ip"}}
        for key, name, field_type in [
            ("configuration_type_name", "Type", "text"), ("configuration_status_name", "Status", "text"),
            ("hostname", "Hostname", "text"), ("primary_ip", "Primary IP", "text"),
            ("mac_address", "MAC address", "text"), ("manufacturer_name", "Manufacturer", "text"),
            ("model_name", "Model", "text"), ("serial_number", "Serial number", "text"),
            ("asset_tag", "Asset tag", "text"), ("purchased_at", "Purchased", "date"),
            ("installed_at", "Installed", "date"), ("warranty_expires_at", "Warranty expires", "date"),
            ("notes", "Notes", "textbox"), ("ip_address", "IP address", "text"), ("interfaces", "Interfaces", "textbox"),
        ]
    ],
}


async def _count(table: str, where: dict | None = None) -> int:
    return (await tables.query(table, where=where, limit=1)).total


class _Progress:
    """Persist a step's exact counts at a bounded rate, including during long pages."""

    def __init__(self, save):
        self.save = save

    async def start(self, step, phase, total):
        self.total = total
        self.done = 0
        self.last = monotonic()
        await self.save(step=step, phase=phase, step_processed=0, step_total=total)

    async def advance(self, size=1, **patch):
        self.done += size
        now = monotonic()
        if patch or self.done == self.total or now - self.last >= 1:
            await self.save(step_processed=self.done, **patch)
            self.last = now


async def _latest(*, check_execution: bool = True) -> dict:
    result = await tables.query(UPGRADES_TABLE, where={"upgrade": VERSION},
                                order_by="attempt", order_dir="desc", limit=1)
    if not result.documents:
        return {"state": "required"}
    run = result.documents[0].data
    if run["state"] == "verified":
        run = {**run, "state": "running"}
    if check_execution and run["state"] == "running" and run.get("execution_id"):
        execution = await workflows.get(run["execution_id"])
        status = getattr(execution, "status", None)
        if str(getattr(status, "value", status)).lower() in {
            "failed", "cancelled", "timeout", "timed_out", "success", "completed",
        }:
            # A hard stop can leave the final progress write behind. Never take
            # over a live worker merely because its last page was slow.
            return {**run, "state": "failed", "message": "The upgrade stopped. Retry to verify and resume."}
    return run


def _public(run: dict, can_run: bool) -> dict:
    result = {"state": run["state"], "can_run": can_run, "phase": "", "processed": 0, "total": 0}
    if can_run:
        result.update({k: run[k] for k in ("phase", "processed", "total", "message", "step", "step_processed", "step_total") if k in run})
    return result


async def _preflight() -> None:
    cursor = ""
    while True:
        page = await tables.query(migration.RUNS_TABLE, limit=PAGE_SIZE, after_document_id=cursor, skip_count=True)
        for row in page.documents:
            run = await migration._reconcile_worker_status(str(row.id), row.data)
            if run.get("status") in migration.ACTIVE_STATUSES:
                raise UserError("Finish or cancel the active IT Glue import before retrying the upgrade.")
            recovery = await export_recovery._reconcile_execution(str(row.id), run.get("recovery") or {})
            if recovery.get("status") in export_recovery.RECOVERY_ACTIVE:
                raise UserError("Finish or cancel IT Glue file recovery before retrying the upgrade.")
        if len(page.documents) < PAGE_SIZE:
            break
        cursor = str(page.documents[-1].id)
    pending = await tables.query("docs-record-writes", where={"kind": {"in": ["configurations", "flexible-assets"]}}, limit=1)
    if pending.documents:
        raise UserError("Resolve the outstanding asset write in docs-record-writes before retrying.")


async def _seed_type() -> None:
    row = await tables.get(TYPES, CONFIGURATION_TYPE_ID)
    if not row:
        await tables.insert(TYPES, SEED_TYPE, id=CONFIGURATION_TYPE_ID)
    elif row.data != SEED_TYPE:
        raise UserError("The initial configuration type ID is already in use. Review it before retrying.")


async def _pages(table: str, where: dict | None = None):
    cursor = ""
    while True:
        page = await tables.query(table, where=where, limit=PAGE_SIZE, after_document_id=cursor, skip_count=True)
        if page.documents:
            yield page.documents
        if len(page.documents) < PAGE_SIZE:
            break
        cursor = str(page.documents[-1].id)


async def _seed_navigation() -> set[str]:
    types = {str(row.id): str(row.data.get("name") or "") async for batch in _pages(TYPES) for row in batch}
    await navigation.seed_navigation(sorted(types, key=lambda key: types[key].casefold()))
    return set(types)


async def _verified_patch(table: str, row, patch: dict) -> None:
    if not patch:
        return
    await tables.update(table, str(row.id), patch)
    saved = await tables.get(table, str(row.id))
    if not saved or saved.data != {**row.data, **patch}:
        raise UserError(f"Could not verify the update to {table} on record {row.id}.")


async def _references(progress: _Progress) -> None:
    revisions = {"kind": "configurations"}
    await progress.start(2, "Updating history", await _count("docs-revisions", revisions))
    async for batch in _pages("docs-revisions", revisions):
        for row in batch:
            values = asset_fields("configurations", row.data["values"])
            if "restricted" not in row.data["values"]:
                values.pop("restricted")
            await _verified_patch("docs-revisions", row, {"kind": "flexible-assets", "values": values})
            await progress.advance()
    links = {field: {field: "configurations"} for field in ("source_type", "target_type")}
    await progress.start(3, "Updating links", sum([await _count("docs-relationships", where) for where in links.values()]))
    for field, where in links.items():
        async for batch in _pages("docs-relationships", where):
            for row in batch:
                await _verified_patch("docs-relationships", row, {field: "flexible_assets"})
                await progress.advance()
    attachments = {"parent_type": {"in": ["configurations", "flexible_assets", "flexible-assets"]}}
    await progress.start(4, "Checking attachments", await _count("docs-attachments", attachments))
    async for batch in _pages("docs-attachments", attachments):
        ids = {str(row.data.get("parent_id") or "") for row in batch} - {""}
        parents = {}
        if ids:
            page = await tables.query(ASSETS_TABLE, document_ids=list(ids), limit=PAGE_SIZE, skip_count=True)
            parents = {str(parent.id): parent.data for parent in page.documents}
        for row in batch:
            parent = parents.get(str(row.data.get("parent_id")))
            if parent and parent["organization_id"] == row.data.get("organization_id"):
                # Never attach an orphaned file to a different tenant or record.
                type_id = parent.get("flexible_asset_type_id")
                if (row.data["parent_type"] == "configurations") != (type_id == CONFIGURATION_TYPE_ID):
                    if row.data.get("flexible_asset_type_id") != type_id:
                        raise UserError(f"Conflicting attachment parent on record {row.id}.")
                else:
                    patch = {"parent_type": "flexible_assets", "flexible_asset_type_id": type_id}
                    await _verified_patch("docs-attachments", row, {k: v for k, v in patch.items() if row.data.get(k) != v})
            await progress.advance()


async def _grants(type_ids: set[str], progress: _Progress) -> None:
    # Expand a legacy custom-only wildcard before retiring it. A principal
    # that already had both grants may retain the all-types wildcard.
    if type_ids.intersection({*docs_access.CORE_TYPES, "configurations", docs_access.ALL_ASSETS, "none"}):
        raise UserError("An asset type ID conflicts with a reserved access key. Review the type before retrying.")
    for table, field in ((docs_access.GRANTS_TABLE, "type_key"), (docs_access.STAFF_TABLE, "value")):
        staff = table == docs_access.STAFF_TABLE
        where = {field: {"in": ["configurations", docs_access.ALL_ASSETS, CONFIGURATION_TYPE_ID]}}
        if staff:
            where["kind"] = "type"
        step = 6 if staff else 5
        phase = "Migrating staff permissions" if staff else "Migrating customer permissions"
        await progress.start(step, phase, 0)
        groups = {}
        async for batch in _pages(table, where):
            for row in batch:
                d = row.data
                org = d["organization_id"]
                kind = "staff" if staff else d["principal_kind"]
                principal = d["user_id"] if staff else d["principal_id"]
                groups.setdefault((org, kind, principal), []).append(row)
        custom_targets = sorted(type_ids - {CONFIGURATION_TYPE_ID})
        # A wildcard can expand into hundreds of separate grants. Count each
        # verified target, or a single check for a retained/empty grant.
        total = 0
        for rows in groups.values():
            keys = {row.data[field] for row in rows}
            expand = not keys.intersection({"configurations", CONFIGURATION_TYPE_ID})
            total += sum(max(1, len(custom_targets)) if expand and row.data[field] == docs_access.ALL_ASSETS else 1
                         for row in rows)
        if total:
            await progress.start(step, phase, total)
        for (org, kind, principal), rows in groups.items():
            keys = {row.data[field] for row in rows}
            for row in rows:
                old = row.data[field]
                if old == CONFIGURATION_TYPE_ID:
                    await progress.advance()
                    continue
                if old == docs_access.ALL_ASSETS and keys.intersection({"configurations", CONFIGURATION_TYPE_ID}):
                    if kind in {"organization", "user"}:
                        await _verified_patch(table, row, docs_access.grant_file_prefixes(org, old))
                    await progress.advance()
                    continue
                targets = [CONFIGURATION_TYPE_ID] if old == "configurations" else custom_targets
                if not targets and kind == "default":
                    targets = ["none"]
                if not targets and kind == "organization":
                    # An empty custom selection must not start inheriting all types.
                    mode_id = stable_id(org, "type-grant-mode", org)
                    if not await tables.get(table, mode_id):
                        await tables.insert(table, {**row.data, "principal_kind": "mode", "type_key": "custom"}, id=mode_id)
                for index, key in enumerate(targets):
                    data = {**row.data, field: key}
                    if staff:
                        rid = stable_id(org, "staff-access", f"{principal}:type:{key}")
                    elif kind == "default":
                        rid = stable_id(org, "type-grant-default", key)
                    else:
                        rid = stable_id(org, "type-grant", f"{kind}:{principal}:{key}")
                        data.update(docs_access.grant_file_prefixes(org, key))
                    if not await tables.get(table, rid):
                        await tables.insert(table, data, id=rid)
                    saved = await tables.get(table, rid)
                    identity = ("organization_id", "kind", "user_id", field) if staff else ("organization_id", "principal_kind", "principal_id", field)
                    if not saved or any(saved.data.get(k) != data.get(k) for k in identity):
                        raise UserError(f"Conflicting permission on {table} record {rid}.")
                    if index + 1 < len(targets):
                        await progress.advance()
                await tables.delete_document(table, str(row.id))
                if await tables.get(table, str(row.id)):
                    raise UserError("A legacy permission could not be retired. Retry the upgrade.")
                await progress.advance()


async def _transfer(table: str, kind: str, type_ids: set[str], *, verify: bool):
    async for batch in _pages(table):
        expected = {}
        for row in batch:
            if not row.data.get("organization_id"):
                raise UserError(f"Missing organization in {table} on record {row.id}. Review the source record.")
            if "asset_kind" in row.data or (kind == "flexible-assets" and row.data.get("flexible_asset_type_id") == CONFIGURATION_TYPE_ID):
                raise UserError(f"Conflicting asset type in {table} on record {row.id}. Review the source record.")
            converted = asset_fields(kind, row.data)
            if converted.get("flexible_asset_type_id"):
                type_ids.add(str(converted["flexible_asset_type_id"]))
            expected[str(row.id)] = converted
        existing = await tables.query(ASSETS_TABLE, document_ids=list(expected), limit=PAGE_SIZE, skip_count=True)
        for row in existing.documents:
            if expected.pop(str(row.id)) != row.data:
                raise UserError(f"Conflicting data for asset {row.id}. Review both copies before retrying.")
        if expected:
            if verify:
                raise UserError("Some assets are missing. Retry to copy and verify them.")
            await tables.insert_batch(ASSETS_TABLE, [{"id": key, "data": data} for key, data in expected.items()])
        yield len(batch)


async def _publish_completion() -> None:
    """Mirror the verified version without exposing the private migration row."""
    marker = {"upgrade": VERSION}
    row = await tables.get(COMPLETIONS_TABLE, UPGRADE_ID)
    if row is None:
        try:
            await tables.insert(COMPLETIONS_TABLE, marker, id=UPGRADE_ID)
            return
        except Exception:
            # Another status call may have published while we were inserting.
            row = await tables.get(COMPLETIONS_TABLE, UPGRADE_ID)
            if row is None:
                raise
    if row.data != marker:
        raise UserError("The Docs upgrade completion marker is invalid.")


async def _run(previous: dict) -> dict:
    # Create-only deterministic attempt IDs let simultaneous clicks converge.
    number = int(previous.get("attempt", 0)) + 1
    run_id = str(uuid5(UUID(UPGRADE_ID), str(number)))
    run = {"upgrade": VERSION, "attempt": f"{number:012d}", "state": "running",
           "execution_id": str(context.execution_id), "phase": "Checking records", "processed": 0, "total": 0}
    try:
        await tables.insert(UPGRADES_TABLE, run, id=run_id)
    except Exception:
        other = await tables.get(UPGRADES_TABLE, run_id)
        if other is None:
            raise
        return _public(await _latest(), True)

    async def progress(**patch):
        run.update(patch)
        await tables.update(UPGRADES_TABLE, run_id, patch)

    try:
        await _preflight()
        await _seed_type()
        type_ids = await _seed_navigation()
        count = sum([await _count(table) for table, _, _ in SOURCES])
        await progress(total=count * 2)
        tracker = _Progress(progress)
        for verify in (False, True):
            if verify:
                await _references(tracker)
                await _grants(type_ids, tracker)
            await tracker.start(7 if verify else 1, "Verifying records" if verify else "Copying records", count)
            for table, kind, phase in SOURCES:
                if not verify:
                    await progress(phase=phase)
                async for size in _transfer(table, kind, type_ids, verify=verify):
                    await tracker.advance(size, processed=run["processed"] + size)
        await tracker.start(7, "Checking final counts", 0)
        await _preflight()
        if run["processed"] != run["total"] or await _count(ASSETS_TABLE) != count:
            raise UserError("Asset counts changed during the upgrade. Review the source tables and retry.")
        await progress(state="verified", phase="Verified")
        # Commit verification before publishing readiness to Docs roles.
        await tables.insert(UPGRADES_TABLE, {**run, "state": "complete", "phase": "Verified"}, id=UPGRADE_ID)
    except Exception as exc:
        message = str(exc) if isinstance(exc, UserError) else "The upgrade stopped. Check the execution and retry."
        await progress(state="failed", message=message)
        raise
    await _publish_completion()
    return _public({**run, "state": "complete", "phase": "Verified"}, True)


@workflow(name="docs_upgrade_status", description="Check Docs readiness and show upgrade progress to provider administrators.", category="Bifrost Docs")
async def docs_upgrade_status() -> dict:
    await docs_access.require_docs_user()
    if await is_ready():
        # Also backfill installs that completed before the public marker existed.
        await _publish_completion()
        return _public({"state": "complete"}, False)
    admin = docs_access.caller_is_provider() and await docs_access.caller_is_docs_admin()
    run = await _latest(check_execution=admin)
    if run["state"] == "required":
        run["total"] = sum([await _count(table) for table, _, _ in SOURCES])
        if not run["total"] and not await _count(ASSETS_TABLE) and not await _has_legacy_state():
            # Any Docs user's first visit can initialize a blank install. No
            # legacy data, access grants or migration jobs are modified here.
            await _initialize_empty()
            await _publish_completion()
            return _public({"state": "complete"}, admin)
    return _public(run if admin else {"state": "required"}, admin)


async def _has_legacy_state() -> bool:
    # Even before its first row arrives, a legacy import or outstanding write
    # requires the administrator's preflight and verification path.
    if (await tables.query(migration.RUNS_TABLE, limit=1, skip_count=True)).documents:
        return True
    writes = await tables.query("docs-record-writes", where={"kind": {"in": ["configurations", "flexible-assets"]}}, limit=1)
    if writes.documents:
        return True
    for table, field in ((docs_access.GRANTS_TABLE, "type_key"), (docs_access.STAFF_TABLE, "value")):
        where = {field: {"in": ["configurations", docs_access.ALL_ASSETS]}}
        if table == docs_access.STAFF_TABLE:
            where["kind"] = "type"
        if (await tables.query(table, where=where, limit=1, skip_count=True)).documents:
            return True
    return False


async def _initialize_empty() -> None:
    try:
        await _seed_type()
    except Exception:
        existing = await tables.get(TYPES, CONFIGURATION_TYPE_ID)
        if not existing or existing.data != SEED_TYPE:
            raise
    try:
        await _seed_navigation()
    except Exception:
        if not await tables.get(navigation.TABLE, navigation.LAYOUT):
            raise
    try:
        await tables.insert(UPGRADES_TABLE, {"upgrade": VERSION, "state": "complete", "attempt": "000000000000"}, id=UPGRADE_ID)
    except Exception:
        if not await is_ready():
            raise


@workflow(name="docs_run_upgrade", description="Copy and verify legacy configurations and custom assets for this Docs installation.", category="Bifrost Docs")
async def docs_run_upgrade() -> dict:
    await docs_access.require_provider_admin("Upgrading Docs")
    if await is_ready():
        await _publish_completion()
        return _public({"state": "complete"}, True)
    previous = await _latest()
    if previous["state"] in {"running", "complete"}:
        return _public(previous, True)
    return await _run(previous)
