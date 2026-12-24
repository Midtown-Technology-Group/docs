"""IT Glue records whose text looks like it carries a credential are skipped, not imported.

Every credential here is made up. Values are assembled at run time so no
literal in this file looks like a real secret.
"""

from __future__ import annotations

import json
import time
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
import yaml

from functions import indexing, migration
from modules import text_hold
from modules.indexing_core import contains_secret_like_text
from modules.migration_core import RESOURCE_SPECS, stable_id
from tests.test_itglue_file_hold import Tables, Tripwire

ORG = "org-a"
GROUPS = [f"{n}{n}{n}000" for n in range(1, 9)]
KEY = "-".join(GROUPS)
WORD = "Example" + "9!"


def _spec(name: str):
    return next(spec for spec in RESOURCE_SPECS if spec.name == name)


@pytest.mark.parametrize("text, signal", [
    (f"Recovery {KEY}", "bitlocker_key"),
    (f"<td>{' '.join(GROUPS)}</td>", "bitlocker_key"),
    ("-".join(GROUPS[:6]), "bitlocker_key"),  # cut short
    ("\u2011".join(GROUPS), "bitlocker_key"),  # non-breaking hyphens
    ("-----BEGIN RSA " + "PRIVATE KEY-----", "private_key"),
    (f"Password: {WORD}", "password"),
    (f"<p><b>Password</b>:&nbsp;{WORD}</p>", "password"),
    (f"<tr><td>Password</td><td>{WORD}</td></tr>", "password"),
    (f"pass\u200bword: {WORD}", "password"),
    (f"admin_password = {WORD}", "password"),
    ("password: admin", "password"),  # a default that ends in "in" once slipped through
    ("pw is hunter2x", "password"),
    ("WiFi key - " + "spring2024", "password"),
    ("client secret: " + "A1b2C3d4E5f6G7", "api_key"),
    ("Alarm code: 4821", "pin"),
    ("https://admin:" + "example1@10.0.0.1/", "url_credential"),
    ('<a href="https://x.test/?user=a&amp;password=' + 'example1">open</a>', "url_credential"),
])
def test_credential_text_is_flagged(text, signal) -> None:
    assert signal in text_hold.scan_text(text)


def _table(*rows: list[str]) -> str:
    return "<table>" + "".join("<tr>" + "".join(f"<td><p>{cell}</p></td>" for cell in row) + "</tr>" for row in rows) + "</table>"


@pytest.mark.parametrize("text", [
    'the password is "password") and set the clock',
    "The guest password is \u201cwinter\u201d for now",
    'currently the temporary password "password"',
    "Password is Welcome",
    "The password is winter.",
    "Password is winter\nUsername is front desk",
    "Pass: Welcome",
    f"changed the password to {WORD} today",
    f"password is: {WORD}",
    f"Password for the front desk: {WORD}",
    f"What is the wifi password? {WORD}",
    f"Username / Password\n\njsmith@example.test / {WORD}",
    _table(["PC", "Password"], ["Front desk", "Welcome"], ["Back office", "Summer"]),
    _table(["Site", "User", "Wi-Fi password"], ["Main", "guest", WORD]),
    _table(["Username / Password", f"jsmith / {WORD}"]),
    _table(["Password", "winter"]),
    _table(["Layout"], [_table(["User", "Password"], ["admin", "winter"])]),
])
def test_a_plain_word_or_a_table_cell_can_be_the_password(text) -> None:
    assert "password" in text_hold.scan_text(text)


@pytest.mark.parametrize("text", [
    "The password is required.", "Password is never shared with the vendor", "The password is stored in Keeper.",
    "Change the password to something you will remember", "Their password was reset.", "The password is unique to each site",
    "Click Forgot password? Then enter your email", "Password reset link: https://portal.example.test/reset",
    "Password expiration policy", "Enter your password and click Next.",
    _table(["User", "Password"], ["jsmith", "See Keeper"], ["admin", "N/A"], ["guest", ""]),
    _table(["Password", "Contact"], ["https://vault.example.test", "317-555-0100"]),
    _table(["Password Expiration", "Winter"], ["90 days", "Summer"]),
    _table(["Setting", "Value"], ["Password", "Required"]),
    _table(["User", "See Keeper"], ["Password", "See Keeper"], ["Notes", "Lobby"], ["Vendor", "Acme"]),
])
def test_prose_and_tables_about_passwords_are_not_flagged(text) -> None:
    assert text_hold.scan_text(text) == set()


def test_a_large_pasted_document_is_checked_quickly() -> None:
    blob = "aB3+/xYz9" * 60_000
    started = time.monotonic()
    assert text_hold.scan_text(f"<table><tr><td>{blob}</td></tr></table><p>{'password ' * 5_000}</p>") == set()
    assert time.monotonic() - started < 5


@pytest.mark.parametrize("text", [
    "", "Restart the router and wait.", "Password: see Keeper", "Password: stored in IT Glue", "Password: N/A",
    "Reset the user's password in the portal.", "Serial 123456-789012", "Call 317-555-0100 ext 4821",
    "2026-12-01T00:00:00Z", "00:11:22:33:44:55", "https://portal.example/login?next=/home", "[REDACTED]",
])
def test_ordinary_text_is_not_flagged(text) -> None:
    assert text_hold.scan_text(text) == set()


def test_every_place_a_row_carries_source_text_is_checked() -> None:
    for row in ({"name": f"Laptop {KEY}"}, {"notes": KEY}, {"traits": {"info": [{"note": KEY}]}},
                {"raw": {"attributes": {"description": KEY}}}, {"interfaces": [{"attributes": {"notes": KEY}}]}):
        for kind in ("configurations", "documents", "locations", "domains", "flexible_assets", "document_folders"):
            assert "bitlocker_key" in text_hold.scan_row(kind, row), (kind, list(row))


def test_a_value_in_a_field_named_for_a_password_is_flagged_without_a_label_in_the_text() -> None:
    assert text_hold.scan_row("flexible_assets", {"traits": {"Admin Password": "winter"}}) == ["password"]
    assert text_hold.scan_row("flexible_assets", {"traits": {"Admin Password": "[REDACTED]", "Password Policy": "strict"}}) == []
    assert text_hold.scan_row("flexible_assets", {"secret_fields": ["admin-password"], "traits": {}}) == []


def test_a_title_alone_does_not_hold_a_document_while_its_files_are_kept_out() -> None:
    assert text_hold.scan_row("documents", {"name": "Bitlocker Keys", "content": "<p>See image</p>"}) == []
    assert text_hold.scan_row("documents", {"name": f"Wifi password: {WORD}", "content": ""}) == ["password"]
    assert text_hold.scan_row("documents", {"name": "Bitlocker Keys", "content": f"<p>{KEY}</p>"}) == ["bitlocker_key"]


def test_a_software_license_key_is_not_held_but_other_long_keys_are() -> None:
    value = "ABCDE-12345-" + "FGHIJ-67890"
    assert text_hold.scan_text(f"License key: {value}") == set()
    for label in ("API key", "Secret key", "Client secret", "Access token"):
        assert "api_key" in text_hold.scan_text(f"{label}: {value}"), label


def test_a_credential_title_holds_documents_only_and_taxonomy_is_never_held(monkeypatch) -> None:
    monkeypatch.setattr(text_hold.file_hold, "itglue_files_held", lambda: False)
    assert text_hold.scan_row("documents", {"name": "Bitlocker Keys", "content": "<p>See image</p>"}) == ["title"]
    assert text_hold.scan_row("configurations", {"name": "Login server"}) == []
    assert text_hold.scan_row("flexible_asset_types", {"fields": [{"name": "Password", "hint": f"password: {WORD}"}]}) == []


def test_neighbouring_values_are_not_joined_into_a_match() -> None:
    assert text_hold.scan_row("configurations", {"category": "Password", "asset_tag": "ab12cd34"}) == []


def test_search_also_refuses_a_recovery_key() -> None:
    assert contains_secret_like_text(f"Key {KEY}") and not contains_secret_like_text("-".join(GROUPS[:2]))


@pytest.fixture
def importer(monkeypatch):
    store, calls, indexed, related = Tables(), [], [], []

    async def sync_index(org, doc):
        indexed.append(doc)

    async def store_related(*args, **kwargs):
        related.append(args)

    monkeypatch.setattr(migration, "tables", store)
    monkeypatch.setattr(migration, "_store_related_items", store_related)
    monkeypatch.setattr(indexing, "sync_document_index", sync_index)

    async def run(name: str, attributes: dict, sections: list | None = None, run_id: str = "run-1", source_id: str = "500"):
        source = {"id": source_id, "attributes": {"updated-at": "2026-12-01T00:00:00Z", **attributes}}
        hydrated = {**source, **({"_sections": sections} if sections else {})}

        async def hydrate(*args, **kwargs):
            return hydrated, [], []

        monkeypatch.setattr(migration, "_hydrate_resource", hydrate)
        result = await migration._process_resource(Tripwire("itglue", calls), run_id, "1", ORG, _spec(name), source, "bulk")
        return result, store.rows[migration.ITEMS_TABLE][migration.migration_item_id(run_id, ORG, name, source_id)]

    return SimpleNamespace(run=run, store=store, indexed=indexed, related=related)


@pytest.mark.asyncio
@pytest.mark.parametrize("name, attributes, sections", [
    ("documents", {"name": f"Laptop {KEY}"}, None),
    ("documents", {"name": "Laptop"}, [{"id": "s1", "attributes": {"content": f"<p>{KEY}</p>"}}]),
    ("locations", {"name": "Main", "notes": KEY}, None),
    ("domains", {"name": "example.test", "notes": KEY}, None),
])
async def test_a_flagged_record_saves_nothing_and_reports_only_the_signal(importer, name, attributes, sections) -> None:
    result, item = await importer.run(name, attributes, sections)
    assert result == "skipped"
    assert (item["status"], item["disposition"], item["held_text_signals"]) == ("skipped", "held_for_credential_review", ["bitlocker_key"])
    assert item["source_id"] == "500"
    assert set(importer.store.rows) == {migration.ITEMS_TABLE}  # no row, map, relationship or audit entry
    assert importer.indexed == [] and importer.related == []
    assert KEY not in json.dumps(importer.store.rows) and GROUPS[0] not in json.dumps(importer.store.rows)


@pytest.mark.asyncio
async def test_a_clean_record_imports_and_a_held_one_imports_after_cleanup(importer) -> None:
    assert (await importer.run("documents", {"name": f"Laptop {KEY}"}))[0] == "skipped"
    result, item = await importer.run("documents", {"name": "Laptop", "updated-at": "2026-12-02T00:00:00Z"}, run_id="run-2")
    assert result == "succeeded" and item["disposition"] == "upserted" and not item.get("held_text_signals")
    destination = stable_id(ORG, "documents", "500")
    assert importer.store.rows["docs-documents"][destination]["name"] == "Laptop"
    assert importer.indexed == [destination]


@pytest.mark.asyncio
async def test_a_saved_copy_is_untouched_when_the_source_gains_a_credential(importer) -> None:
    await importer.run("documents", {"name": "Laptop"}, [{"id": "s1", "attributes": {"content": "<p>Clean</p>"}}])
    before = {table: json.dumps(rows, sort_keys=True) for table, rows in importer.store.rows.items() if table != migration.ITEMS_TABLE}
    result, item = await importer.run("documents", {"name": "Laptop", "updated-at": "2026-12-02T00:00:00Z"},
                                      [{"id": "s1", "attributes": {"content": f"<p>{KEY}</p>"}}], run_id="run-2")
    assert result == "skipped" and item["disposition"] == "held_for_credential_review"
    after = {table: json.dumps(rows, sort_keys=True) for table, rows in importer.store.rows.items() if table != migration.ITEMS_TABLE}
    assert after == before


@pytest.mark.asyncio
async def test_backfilling_new_columns_does_not_let_a_credential_in(importer) -> None:
    await importer.run("locations", {"name": "Main"})
    destination = stable_id(ORG, "locations", "500")
    importer.store.rows["docs-locations"][destination].pop("notes")
    await importer.run("locations", {"name": "Main", "notes": KEY}, run_id="run-2")
    assert KEY not in json.dumps(importer.store.rows)


def test_migration_items_declare_the_signal_column() -> None:
    tables = yaml.safe_load((Path(__file__).parents[1] / ".bifrost" / "tables.yaml").read_text())["tables"]
    items = next(table for table in tables.values() if table["name"] == migration.ITEMS_TABLE)
    assert {"name": "held_text_signals", "type": "json"} in items["schema"]["columns"]


@pytest.mark.asyncio
async def test_status_counts_held_records(monkeypatch) -> None:
    counted = []

    async def count(table, where):
        counted.append((table, where))
        return 3 if where.get("disposition") else 0

    run = SimpleNamespace(id="run-1", data={"status": "completed"})
    monkeypatch.setattr(migration, "_require_migration_operator", lambda: None)
    monkeypatch.setattr(migration, "_reconcile_worker_status", AsyncMock(side_effect=lambda _, row: row))
    monkeypatch.setattr(migration, "_get_run", AsyncMock(return_value=(run, run.data)))
    monkeypatch.setattr(migration.tables, "count", count)
    monkeypatch.setattr(migration.tables, "query", AsyncMock(return_value=SimpleNamespace(documents=[run])))
    assert (await migration.docs_migration_status("run-1"))["counts"]["held_for_credentials"] == 3
    assert (migration.ITEMS_TABLE, {"run_id": "run-1", "disposition": "held_for_credential_review"}) in counted
