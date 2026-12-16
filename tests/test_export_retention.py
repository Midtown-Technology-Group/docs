import asyncio
from datetime import datetime, timedelta, timezone

import pytest

from functions import exports

from test_exports import _run_to_completion, env  # noqa: F401  (env is a fixture)


def _age(env, export_id, **delta):
    """Move a job's expiry into the past (or future) by ``delta``."""
    row = env.tables.rows["docs-exports"][export_id]
    row["expires_at"] = (datetime.now(timezone.utc) + timedelta(**delta)).isoformat()


def test_retention_days_are_validated():
    assert exports.normalize_retention_days(None) == exports.RETENTION_DEFAULT_DAYS
    assert exports.normalize_retention_days(1) == 1 and exports.normalize_retention_days("14") == 14
    for bad in (0, 15, -3, "abc", 2.5):
        with pytest.raises(exports.UserError, match="1 to 14 days"):
            exports.normalize_retention_days(bad)


def test_completed_export_expires_after_its_retention(env):
    started = asyncio.run(exports.docs_export_start(["org-a"], ["documents"], retention_days=2))
    _run_to_completion(env, started["id"])
    row = env.tables.rows["docs-exports"][started["id"]]
    completed = datetime.fromisoformat(row["completed_at"])
    assert datetime.fromisoformat(row["expires_at"]) - completed == timedelta(days=2)

    listed = asyncio.run(exports.docs_export_list())["exports"][0]
    assert listed["downloadable"] is True and listed["retention_days"] == 2 and listed["expires_at"] == row["expires_at"]
    assert asyncio.run(exports.docs_export_download(started["id"]))["url"]

    _age(env, started["id"], minutes=-1)
    with pytest.raises(exports.UserError, match="expired"):
        asyncio.run(exports.docs_export_download(started["id"]))
    env.tables.rows["docs-exports"][started["id"]]["status"] = "failed"
    with pytest.raises(exports.UserError, match="expired"):
        asyncio.run(exports.docs_export_resume(started["id"]))


def test_listing_purges_expired_jobs_and_their_files(env):
    started = asyncio.run(exports.docs_export_start(["org-a"], ["documents"], retention_days=1))
    _run_to_completion(env, started["id"])
    path = env.tables.rows["docs-exports"][started["id"]]["file_path"]
    assert (exports.EXPORT_LOCATION, path) in env.files.stored

    _age(env, started["id"], seconds=-5)
    assert asyncio.run(exports.docs_export_list())["exports"] == []
    assert started["id"] not in env.tables.rows["docs-exports"]
    assert (exports.EXPORT_LOCATION, path) not in env.files.stored
    assert [event["organization_id"] for event in env.tables.audit("export.expired")] == ["org-a"]


def test_scheduled_purge_deletes_only_expired_jobs(env):
    keep = asyncio.run(exports.docs_export_start(["org-a"], ["documents"], retention_days=14))
    _run_to_completion(env, keep["id"])
    drop = asyncio.run(exports.docs_export_start(["org-a"], ["documents"], retention_days=1))
    _run_to_completion(env, drop["id"])
    _age(env, drop["id"], hours=-1)
    drop_path = env.tables.rows["docs-exports"][drop["id"]]["file_path"]

    preview = asyncio.run(exports.docs_exports_purge_expired(dry_run=True))
    assert preview["expired"] == 1 and preview["purged"] == 0 and drop["id"] in env.tables.rows["docs-exports"]

    result = asyncio.run(exports.docs_exports_purge_expired())
    assert result["purged"] == 1 and result["ids"] == [drop["id"]]
    assert set(env.tables.rows["docs-exports"]) == {keep["id"]}
    assert (exports.EXPORT_LOCATION, drop_path) not in env.files.stored


def test_running_jobs_are_spared_until_abandoned(env):
    started = asyncio.run(exports.docs_export_start(["org-a"], ["documents"], retention_days=1))
    row = env.tables.rows["docs-exports"][started["id"]]
    _age(env, started["id"], hours=-1)
    assert row["status"] == "queued"
    assert asyncio.run(exports.docs_exports_purge_expired())["purged"] == 0

    row["updated_at"] = (datetime.now(timezone.utc) - timedelta(days=2)).isoformat()
    assert asyncio.run(exports.docs_exports_purge_expired())["purged"] == 1


def test_rows_from_before_retention_use_the_default(env):
    started = asyncio.run(exports.docs_export_start(["org-a"], ["documents"]))
    _run_to_completion(env, started["id"])
    row = env.tables.rows["docs-exports"][started["id"]]
    del row["expires_at"], row["retention_days"]
    row["completed_at"] = (datetime.now(timezone.utc) - timedelta(days=exports.RETENTION_DEFAULT_DAYS, minutes=1)).isoformat()
    assert exports.is_expired(row)
    assert asyncio.run(exports.docs_exports_purge_expired())["purged"] == 1


def test_runbooks_take_a_retention_too(env):
    started = asyncio.run(exports.docs_runbook_start(["org-a"], ["documents"], retention_days=3))
    row = env.tables.rows["docs-exports"][started["id"]]
    assert row["retention_days"] == 3 and started["retention_days"] == 3
    listing = asyncio.run(exports.docs_runbook_list())
    assert listing["retention"] == {"min_days": 1, "max_days": 14, "default_days": 7}
    with pytest.raises(exports.UserError, match="1 to 14 days"):
        asyncio.run(exports.docs_runbook_start(["org-a"], ["documents"], retention_days=30))
