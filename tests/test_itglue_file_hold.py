"""The pre-ingestion IT Glue file hold and the image-description hold (Vault ADR-0008).

Every test here runs with both holds on, as in production. Fakes raise on any
file, upload, byte, model or knowledge call that the hold must prevent.
"""

from __future__ import annotations

import inspect
import json
from pathlib import Path
from types import SimpleNamespace

import pytest
import yaml

from functions import export_recovery, indexing, migration
from modules import file_hold, image_descriptions
from modules.migration_core import RESOURCE_SPECS, presentation_fingerprint, stable_id

ROOT = Path(__file__).parents[1]
ORG = "org-a"


class Tripwire:
    """Any attribute is an async call that fails the test."""

    def __init__(self, name: str, calls: list[str]) -> None:
        self._name = name
        self._calls = calls

    def __getattr__(self, attribute: str):
        async def call(*args, **kwargs):
            self._calls.append(f"{self._name}.{attribute}")
            raise AssertionError(f"{self._name}.{attribute} called while held")

        return call


class Tables:
    def __init__(self) -> None:
        self.rows: dict[str, dict[str, dict]] = {}
        self.writes: list[tuple[str, str, str]] = []

    def put(self, table, row_id, data):
        self.rows.setdefault(table, {})[row_id] = dict(data)

    async def get(self, table, row_id, **_):
        data = self.rows.get(table, {}).get(row_id)
        return None if data is None else SimpleNamespace(id=row_id, data=dict(data))

    async def query(self, table, where=None, limit=100, offset=0, **_):
        matches = [SimpleNamespace(id=row_id, data=dict(data)) for row_id, data in self.rows.get(table, {}).items()
                   if all(data.get(key) == value for key, value in (where or {}).items())]
        return SimpleNamespace(documents=matches[offset:offset + limit])

    async def upsert(self, table, row_id, data, **_):
        self.writes.append(("upsert", table, row_id))
        self.put(table, row_id, data)

    async def update(self, table, row_id, data, **_):
        self.writes.append(("update", table, row_id))
        self.rows.setdefault(table, {}).setdefault(row_id, {}).update(data)

    async def delete_document(self, table, row_id, **_):
        self.writes.append(("delete", table, row_id))
        self.rows.get(table, {}).pop(row_id, None)


@pytest.fixture
def held(monkeypatch):
    calls: list[str] = []
    store = Tables()
    monkeypatch.setattr(migration, "tables", store)
    monkeypatch.setattr(migration, "files", Tripwire("files", calls))
    monkeypatch.setattr(export_recovery, "files", Tripwire("files", calls))
    monkeypatch.setattr(image_descriptions, "files", Tripwire("files", calls))
    monkeypatch.setattr(image_descriptions, "ai", Tripwire("ai", calls))
    monkeypatch.setattr(image_descriptions, "tables", Tripwire("description_tables", calls))
    return SimpleNamespace(calls=calls, tables=store, client=Tripwire("itglue", calls))


def _spec(name: str):
    return next(spec for spec in RESOURCE_SPECS if spec.name == name)


def _verified_image_row(image_id: str, parent: str = "doc") -> dict:
    return {
        "organization_id": ORG, "source_system": "itglue", "source_id": image_id, "file_kind": "document_image",
        "parent_type": "documents", "parent_id": parent, "restricted": False, "metadata_registered": True,
        "storage_location": "docs-content", "storage_path": f"{ORG}/itglue/documents/{parent}/{image_id}.png",
        "sha256": "a" * 64, "quarantined": False, "integrity_error": None,
    }


# ---- the gates ---------------------------------------------------------------------

def test_both_holds_are_on_and_released_only_by_a_code_change() -> None:
    assert file_hold.itglue_files_held() is True
    assert file_hold.image_descriptions_held() is True
    for gate in (file_hold.itglue_files_held, file_hold.image_descriptions_held):
        body = inspect.getsource(gate)
        assert body.rstrip().endswith("return True")
        assert "config" not in body and "environ" not in body


# ---- inline image sources ----------------------------------------------------------

@pytest.mark.parametrize("html, expected, count", [
    ('<p>a</p><img src="https://itglue.example/x.png" alt="x">', '<p>a</p><img src="" alt="x">', 1),
    ("<img src='data:image/png;base64,AAAA'>", '<img src="">', 1),
    ("<IMG SRC=https://x.test/y.png>", '<IMG SRC="">', 1),
    ('<img data-src="https://x" srcset="a.png 1x, b.png 2x" src="bifrost-attachment:abc">',
     '<img data-src="" srcset="" src="bifrost-attachment:abc">', 2),
    ('<picture><source srcset="https://x/a.webp"><img src="bifrost-attachment:abc"></picture>',
     '<picture><source srcset=""><img src="bifrost-attachment:abc"></picture>', 1),
    # An incoming managed reference that the caller did not verify is not trusted.
    ('<img src="bifrost-attachment:forged">', '<img src="">', 1),
    ('<img src="bifrost-attachment:abc " srcset="bifrost-attachment:abc 1x">', '<img src="" srcset="">', 2),
    ('<img alt="see src=https://x > there" src="https://y">', '<img alt="see src=https://x > there" src="">', 1),
    ('<a href="https://itglue.example/file.pdf">file</a> text src="https://x"', None, 0),
    ('<img src="">', None, 0),
])
def test_unmanaged_inline_image_sources_are_blanked(html, expected, count) -> None:
    allowed = frozenset({"bifrost-attachment:abc"})
    result, held_count = file_hold.hold_inline_images(html, allowed)
    assert result == (html if expected is None else expected)
    assert held_count == count
    assert file_hold.hold_inline_images(result, allowed) == (result, 0)  # idempotent


def test_without_an_allowed_set_every_image_source_is_blanked() -> None:
    assert file_hold.hold_inline_images('<img src="bifrost-attachment:abc">') == ('<img src="">', 1)


DATA = "data:image/png;base64,iVBORw0KGgo"
EXTERNAL = "https://itglue.example/x.png"


@pytest.mark.parametrize("html, kept_text", [
    # CSS: style blocks (closed, unclosed, nested in rich text), attributes, stylesheet links.
    (f"<p>Before</p><style>body{{background:url({DATA})}}</style><p>After</p>", ["Before", "After"]),
    (f"<div><p>Keep</p><style media='x'>@import '{EXTERNAL}';</style></div>", ["Keep"]),
    (f"<p>Keep</p><style>.a{{background-image:url({EXTERNAL})}}", ["Keep"]),
    (f'<p style="background:url({DATA})">Styled text</p>', ["Styled text"]),
    (f"<td style='background-image: image-set(\"{EXTERNAL}\" 1x)'>Cell</td>", ["Cell"]),
    ('<span style="background:u&#114;l(https://itglue.example/x.png)">Encoded</span>', ["Encoded"]),
    ('<span style="background:\\75 rl(https://itglue.example/x.png)">Escaped</span>', ["Escaped"]),
    (f'<link rel="stylesheet" href="{EXTERNAL}"><p>Linked</p>', ["Linked"]),
    (f'<table background="{EXTERNAL}"><tr><td>Legacy</td></tr></table>', ["Legacy"]),
    (f'<video poster="{DATA}"></video><p>Video</p>', ["Video"]),
    # SVG: inline, nested, embedded images, stray tags, data in use/feImage.
    (f'<p>Diagram:</p><svg><image href="{DATA}"/></svg><p>End</p>', ["Diagram:", "End"]),
    (f'<svg><g><svg><image xlink:href="{EXTERNAL}"/></svg></g></svg><p>Nested</p>', ["Nested"]),
    (f'<p>Open</p><svg><image href="{DATA}"/><p>Tail</p>', ["Open", "Tail"]),
    (f'<image href="{DATA}"><use href="{EXTERNAL}#a"/><feImage href="{DATA}"/><p>Stray</p>', ["Stray"]),
    (f'<svg viewBox="0 0 1 1"><style>@import "{EXTERNAL}";</style><text>Label</text></svg><p>Out</p>', ["Out"]),
    # Embedded documents.
    (f'<object data="{DATA}"><p>fallback</p></object><embed src="{DATA}"><iframe src="{EXTERNAL}"></iframe><p>Doc</p>',
     ["Doc"]),
    (f'<input type="image" src="{EXTERNAL}"><p>Input</p>', ["Input"]),
])
def test_css_svg_and_embedded_image_loads_are_dropped_keeping_text(html, kept_text) -> None:
    result, count = file_hold.hold_inline_images(html, frozenset({"bifrost-attachment:abc"}))
    assert count >= 1
    for marker in ("data:", "itglue.example", "url(", "<style", "<svg", "<image", "<link", "<object", "<embed",
                   "<iframe", "image-set", "@import", "\\75", "&#114;", "<feimage", "<use"):
        assert marker not in result.lower(), (marker, result)
    for text in kept_text:
        assert text in result
    assert file_hold.hold_inline_images(result, frozenset({"bifrost-attachment:abc"})) == (result, 0)


def test_nested_containers_drop_every_level_of_their_content() -> None:
    html = ('<svg><text>outer</text><g><svg><text>middle</text><svg><text>inner</text></svg></svg></g></svg>'
            '<object><iframe>x</iframe>embedded</object><p>Kept</p>')
    result, _ = file_hold.hold_inline_images(html)
    assert result == "<p>Kept</p>"


def test_ordinary_formatting_and_reviewed_references_survive() -> None:
    html = ('<p style="color:red; text-align:center">Red <b>bold</b></p>'
            '<img src="bifrost-attachment:abc" alt="kept" style="width:50%">'
            '<a href="https://vendor.example/docs">link</a>')
    assert file_hold.hold_inline_images(html, frozenset({"bifrost-attachment:abc"})) == (html, 0)


def test_nested_rich_text_fields_are_held_at_any_depth() -> None:
    row = {"traits": {"runbook": {"steps": [
        {"html": f'<ol><li>Open<svg><image href="{DATA}"/></svg></li><li style="background:url({EXTERNAL})">Go</li></ol>'},
        {"html": "<style>a{}</style>Plain"},
    ]}}}
    result, count = file_hold.hold_inline_images_in(row)
    text = json.dumps(result)
    assert count == 3
    assert "data:" not in text and "itglue.example" not in text and "<svg" not in text and "<style" not in text
    assert "Open" in text and "Go" in text and "Plain" in text


@pytest.mark.asyncio
async def test_held_document_body_and_its_index_projection_carry_no_css_or_svg_image(held, monkeypatch) -> None:
    from modules.indexing_core import project_document

    spec = _spec("documents")
    source = {"id": "502", "attributes": {"name": "Network", "updated-at": "2026-12-01T00:00:00Z"}}
    hydrated = {**source, "_sections": [
        {"id": "s1", "attributes": {"resource-type": "Document::Text", "content": (
            f'<style>.hero{{background:url({DATA})}}</style><p style="background-image:url({EXTERNAL})">Core switch</p>'
            f'<svg width="10"><image href="{DATA}"/><text>svg label</text></svg><p>VLAN 20</p>')}},
        {"id": "s2", "attributes": {"resource-type": "Document::Step", "content": f'<div><svg><use href="{EXTERNAL}#i"/></svg>Reboot</div>'}},
    ]}

    async def hydrate(*args, **kwargs):
        return hydrated, [], []

    async def none(*args, **kwargs):
        return None

    monkeypatch.setattr(migration, "_hydrate_resource", hydrate)
    monkeypatch.setattr(migration, "_store_related_items", none)
    monkeypatch.setattr(indexing, "sync_document_index", none)

    assert await migration._process_resource(held.client, "run-1", "1", ORG, spec, source, "bulk") == "succeeded"
    destination = stable_id(ORG, "documents", "502")
    row = held.tables.rows[spec.table][destination]
    entry = project_document(row, organization_id=ORG, document_id=destination).entry
    assert entry is not None
    for text in (json.dumps(row), entry.content):
        for marker in ("data:", "itglue.example", "url(", "<svg", "<style", "svg label"):
            assert marker not in text, (marker, text[:300])
    for kept in ("Core switch", "VLAN 20", "Reboot"):
        assert kept in row["content"] and kept in entry.content
    assert row["presentation_fingerprint"] == presentation_fingerprint(row["content"])
    assert held.calls == []


def test_row_values_are_held_recursively_without_touching_other_content() -> None:
    row = {"name": "Server <b>1</b>", "notes": '<p>See</p><img src="data:image/png;base64,AA">',
           "traits": {"diagram": ['<img src="https://x/y.png">', 7]}, "count": 3}
    result, count = file_hold.hold_inline_images_in(row)
    assert count == 2
    assert result == {"name": "Server <b>1</b>", "notes": '<p>See</p><img src="">',
                      "traits": {"diagram": ['<img src="">', 7]}, "count": 3}


# ---- safe metadata -----------------------------------------------------------------

def test_held_file_reports_carry_only_bounded_safe_metadata() -> None:
    attachment = {"id": "123456", "type": "attachments", "attributes": {
        "attachment-file-name": "passwords.xlsx", "download-url": "https://s3.example/x?token=secret",
        "attachment-content-type": "application/pdf", "attachment-file-size": "2048"}}
    legacy = {"id": "legacy-image:77:88", "type": "document_images", "attributes": {
        "original-src": "https://s3.example/img?sig=secret", "legacy-image-aliases": ["/1/docs/77/images/88"],
        "attachment-content-type": "image/png; charset=x"}}
    missing = {"id": "99", "type": "document_images", "_source_missing": True, "attributes": {}}

    reports = [file_hold.held_file_report(attachment, "attachment"),
               file_hold.held_file_report(legacy, "document_image"),
               file_hold.held_file_report(missing, "document_image")]

    assert reports == [
        {"file_kind": "attachment", "source_id": "123456", "content_type": "application/pdf",
         "declared_size_bytes": 2048, "source_missing": False},
        {"file_kind": "document_image", "source_id": None, "content_type": None,
         "declared_size_bytes": None, "source_missing": False},
        {"file_kind": "document_image", "source_id": "99", "content_type": None,
         "declared_size_bytes": None, "source_missing": True},
    ]
    text = json.dumps(reports)
    for secret in ("passwords.xlsx", "token", "sig=", "s3.example", "legacy-image", "/docs/"):
        assert secret not in text


# ---- migration paths ---------------------------------------------------------------

@pytest.mark.asyncio
async def test_transfer_file_refuses_before_any_call(held) -> None:
    item = {"id": "1", "attributes": {"download-url": "https://s3.example/x"}}
    with pytest.raises(file_hold.FileHoldActive):
        await migration._transfer_file(held.client, ORG, "documents", "doc", item, file_kind="attachment")
    assert held.calls == [] and held.tables.writes == []


@pytest.mark.asyncio
async def test_held_child_sync_fetches_nothing_prunes_no_file_and_still_reconciles_relationships(held, monkeypatch) -> None:
    parent = stable_id(ORG, "documents", "500")
    stale_attachment = stable_id(ORG, "attachment", "404")
    held.tables.put(migration.ATTACHMENTS_TABLE, stale_attachment, {
        "organization_id": ORG, "source_system": "itglue", "source_id": "404", "parent_id": parent,
        "parent_type": "documents", "storage_path": "p", "storage_location": "docs-attachments"})
    held.tables.put(migration.RELATIONSHIPS_TABLE, "rel-stale", {
        "organization_id": ORG, "source_system": "itglue", "source_id": "old", "source_destination_id": parent,
        "source_type": "documents"})
    stored_related: list[list] = []

    async def store_related(org, source_type, destination, related, source_org=None):
        stored_related.append([item["id"] for item in related])

    monkeypatch.setattr(migration, "_store_related_items", store_related)
    included = [
        {"id": "11", "type": "attachments", "attributes": {"attachment-file-name": "a.pdf", "download-url": "https://x"}},
        {"id": "31", "type": "related_items", "attributes": {}},
    ]
    images = [{"id": "21", "type": "document_images", "attributes": {"original-src": "https://x/y.png"}},
              {"id": "legacy-image:500:9", "type": "document_images", "attributes": {}},
              {"id": "22", "type": "document_images", "_source_missing": True, "attributes": {}}]

    reports = await migration._sync_resource_children(
        held.client, ORG, _spec("documents"), parent, included, images, restricted=False, source_org_id="1")

    assert held.calls == []
    assert [(r["file_kind"], r["source_id"]) for r in reports] == [
        ("attachment", "11"), ("document_image", "21"), ("document_image", None), ("document_image", "22")]
    assert stale_attachment in held.tables.rows[migration.ATTACHMENTS_TABLE]  # never pruned while held
    assert stored_related == [["31"]]
    assert "rel-stale" not in held.tables.rows[migration.RELATIONSHIPS_TABLE]  # non-file content reconciles
    assert not any(table == migration.ATTACHMENTS_TABLE for _, table, _ in held.tables.writes)


@pytest.mark.asyncio
@pytest.mark.parametrize("kind, restricted", [("configurations", False), ("flexible_assets", True), ("locations", False)])
async def test_v9_rehearsal_paths_upload_nothing(held, monkeypatch, kind, restricted) -> None:
    async def no_related(*args, **kwargs):
        return None

    monkeypatch.setattr(migration, "_store_related_items", no_related)
    included = [{"id": "41", "type": "attachments", "attributes": {
        "attachment-file-name": "recovery.pdf", "download-url": "https://s3.example/recovery.pdf?sig=x"}}]
    reports = await migration._sync_resource_children(
        held.client, ORG, _spec(kind), stable_id(ORG, kind, "600"), included, [], restricted=restricted)
    assert held.calls == []
    assert reports == [{"file_kind": "attachment", "source_id": "41", "content_type": None,
                        "declared_size_bytes": None, "source_missing": False}]


@pytest.mark.asyncio
async def test_held_document_import_keeps_text_links_only_verified_files_and_reports_metadata(held, monkeypatch) -> None:
    spec = _spec("documents")
    source = {"id": "500", "attributes": {"name": "Runbook", "updated-at": "2026-12-01T00:00:00Z"}}
    gallery_held = {"id": "21", "type": "document_images", "attributes": {"name": "held.png"}}
    gallery_verified = {"id": "23", "type": "document_images", "attributes": {"name": "kept.png"}}
    hydrated = {**source, "_sections": [{"id": "s1", "attributes": {
        "resource-type": "Document::Text",
        "content": ('<p>Step one: open the console.</p>'
                    '<img src="https://itglue.example/developer/images/21">'
                    '<img src="data:image/png;base64,AAAA">'
                    '<img src="https://vendor.example/logo.png">'),
        "document-images": [gallery_held, gallery_verified],
    }}]}
    attachment = {"id": "11", "type": "attachments", "attributes": {
        "attachment-file-name": "secret.pdf", "attachment-content-type": "application/pdf"}}
    verified_id = stable_id(ORG, "document_image", "23")
    held.tables.put(migration.ATTACHMENTS_TABLE, verified_id, _verified_image_row("23", stable_id(ORG, "documents", "500")))
    before = json.dumps(held.tables.rows[migration.ATTACHMENTS_TABLE], sort_keys=True)
    indexed: list[str] = []

    async def hydrate(*args, **kwargs):
        return hydrated, [attachment], [gallery_held, gallery_verified]

    async def no_related(*args, **kwargs):
        return None

    async def sync_index(org, doc):
        indexed.append(doc)

    monkeypatch.setattr(migration, "_hydrate_resource", hydrate)
    monkeypatch.setattr(migration, "_store_related_items", no_related)
    monkeypatch.setattr(indexing, "sync_document_index", sync_index)

    result = await migration._process_resource(held.client, "run-1", "1", ORG, spec, source, "bulk")

    assert result == "succeeded"
    assert held.calls == []
    destination = stable_id(ORG, "documents", "500")
    content = held.tables.rows[spec.table][destination]["content"]
    assert "Step one: open the console." in content
    assert f"bifrost-attachment:{verified_id}" in content  # prior verified file kept
    assert stable_id(ORG, "document_image", "21") not in content  # no reference to a held file
    for unresolved in ("itglue.example", "data:image", "vendor.example"):
        assert unresolved not in content
    assert held.tables.rows[spec.table][destination]["presentation_fingerprint"] == presentation_fingerprint(content)
    assert json.dumps(held.tables.rows[migration.ATTACHMENTS_TABLE], sort_keys=True) == before
    assert indexed == [destination]
    item = held.tables.rows[migration.ITEMS_TABLE][migration.migration_item_id("run-1", ORG, "documents", "500")]
    assert item["status"] == "succeeded" and item["held_file_count"] == 3
    assert [(r["file_kind"], r["source_id"]) for r in item["held_files"]] == [
        ("attachment", "11"), ("document_image", "21"), ("document_image", "23")]
    assert "secret.pdf" not in json.dumps(item)


@pytest.mark.asyncio
async def test_unchanged_document_backfill_changes_nothing_while_held(held) -> None:
    content = '<p>Body</p><img src="https://itglue.example/developer/images/21">'
    destination = {"content": content, "presentation_fingerprint": presentation_fingerprint(content)}
    hydrated = {"id": "500", "attributes": {}, "_sections": [{"id": "s1", "attributes": {"content": content}}]}
    await migration._backfill_document_image_references(
        ORG, "doc", destination, hydrated, [{"id": "21", "type": "document_images", "attributes": {}}])
    assert held.tables.writes == [] and held.calls == []


def test_imported_notes_and_rich_text_fields_carry_no_unmanaged_image_source() -> None:
    source = {"id": "7", "attributes": {"name": "HQ", "notes": '<p>Rack</p><img src="https://itglue.example/r.png">'}}
    row = migration._domain_row(_spec("locations"), source, ORG, "loc")
    assert row["notes"] == '<p>Rack</p><img src="">'
    assert row["name"] == "HQ"


@pytest.mark.asyncio
@pytest.mark.parametrize("change", [
    {},  # control: eligible
    {"parent_id": "another-document"},
    {"source_id": "99"},
    {"restricted": True},
    {"storage_location": "docs-restricted-content"},
    {"organization_id": "org-b"},
    {"parent_type": "flexible_assets"},
    {"file_kind": "attachment"},
    {"metadata_registered": False},
    {"sha256": None},
    {"quarantined": True},
    {"integrity_error": "bad"},
    {"storage_path": "org-b/elsewhere.png"},
    {"source_system": "bifrost"},
])
async def test_only_an_eligible_stored_row_for_this_exact_document_image_is_linked(held, change) -> None:
    document = stable_id(ORG, "documents", "500")
    held.tables.put(migration.ATTACHMENTS_TABLE, stable_id(ORG, "document_image", "23"),
                    {**_verified_image_row("23", document), **change})
    image = {"id": "23", "type": "document_images", "attributes": {}}
    kept = await migration._images_with_managed_files(ORG, _spec("documents"), document, [image], restricted=False)
    assert kept == ([image] if not change else [])


@pytest.mark.asyncio
async def test_a_restricted_document_links_only_its_restricted_stored_image(held) -> None:
    document = stable_id(ORG, "documents", "500")
    image = {"id": "23", "type": "document_images", "attributes": {}}
    held.tables.put(migration.ATTACHMENTS_TABLE, stable_id(ORG, "document_image", "23"),
                    {**_verified_image_row("23", document), "restricted": True,
                     "storage_location": "docs-restricted-content"})
    assert await migration._images_with_managed_files(ORG, _spec("documents"), document, [image], restricted=True) == [image]
    assert await migration._images_with_managed_files(ORG, _spec("documents"), document, [image], restricted=False) == []


@pytest.mark.asyncio
async def test_forged_managed_references_in_imported_content_are_blanked(held, monkeypatch) -> None:
    spec = _spec("documents")
    source = {"id": "501", "attributes": {"name": "Doc", "updated-at": "2026-12-01T00:00:00Z"}}
    victim = stable_id(ORG, "document_image", "777")  # another document's real file
    held.tables.put(migration.ATTACHMENTS_TABLE, victim, _verified_image_row("777", "other-document"))
    hydrated = {**source, "_sections": [{"id": "s1", "attributes": {
        "content": f'<p>Text</p><img src="bifrost-attachment:{victim}"><img srcset="bifrost-attachment:{victim} 1x">'}}]}

    async def hydrate(*args, **kwargs):
        return hydrated, [], []

    async def none(*args, **kwargs):
        return None

    monkeypatch.setattr(migration, "_hydrate_resource", hydrate)
    monkeypatch.setattr(migration, "_store_related_items", none)
    monkeypatch.setattr(indexing, "sync_document_index", none)

    assert await migration._process_resource(held.client, "run-1", "1", ORG, spec, source, "bulk") == "succeeded"
    content = held.tables.rows[spec.table][stable_id(ORG, "documents", "501")]["content"]
    assert victim not in content and "<p>Text</p>" in content
    assert held.calls == []


def _owned_parent(tables: Tables, spec_name: str, source_id: str) -> tuple[str, str]:
    spec = _spec(spec_name)
    destination = stable_id(ORG, spec_name, source_id)
    tables.put(spec.table, destination, {"organization_id": ORG, "source_system": "itglue", "source_id": source_id,
                                        "flexible_asset_type_id": migration.assets.CONFIGURATION_TYPE_ID})
    map_id = migration.source_map_id(ORG, spec_name, source_id)
    tables.put(migration.MAP_TABLE, map_id, {"organization_id": ORG, "resource_type": spec_name,
                                             "source_id": source_id, "destination_id": destination})
    return destination, map_id


@pytest.mark.asyncio
@pytest.mark.parametrize("spec_name, parent_type", [("configurations", "flexible_assets"), ("documents", "documents")])
async def test_source_deletion_of_a_parent_with_stored_files_is_held_after_bindings_are_withdrawn(
    held, monkeypatch, spec_name, parent_type
) -> None:
    destination, map_id = _owned_parent(held.tables, spec_name, "600")
    held.tables.put(migration.ATTACHMENTS_TABLE, "file-1", {
        "organization_id": ORG, "source_system": "itglue", "source_id": "41", "parent_type": parent_type,
        "parent_id": destination, "storage_path": f"{ORG}/f.pdf", "storage_location": "docs-attachments"})
    held.tables.put(migration.RELATIONSHIPS_TABLE, "rel-1", {
        "organization_id": ORG, "source_system": "itglue", "source_type": spec_name, "source_destination_id": destination})
    withdrawn: list[tuple] = []

    async def withdraw(org, kind, asset, reason):
        withdrawn.append((org, kind, asset, reason))
        return 0

    monkeypatch.setattr(migration.credential_bindings, "withdraw_asset_bindings", withdraw)
    monkeypatch.setattr(indexing, "delete_document_index", Tripwire("index", held.calls).delete)
    before = json.dumps(held.tables.rows, sort_keys=True)

    with pytest.raises(migration.DeletionHeldForFileReview):
        await migration._delete_owned_resource(ORG, _spec(spec_name), "600", destination)

    assert withdrawn == ([(ORG, spec_name, destination, "source_deleted")]
                         if spec_name in migration.credential_bindings.ASSET_KINDS else [])
    assert json.dumps(held.tables.rows, sort_keys=True) == before  # parent, file, relationship and map kept
    assert held.calls == [] and held.tables.writes == []


@pytest.mark.asyncio
async def test_source_deletion_without_files_still_completes_while_held(held, monkeypatch) -> None:
    destination, map_id = _owned_parent(held.tables, "locations", "700")
    held.tables.put(migration.RELATIONSHIPS_TABLE, "rel-1", {
        "organization_id": ORG, "source_system": "itglue", "source_type": "locations", "source_destination_id": destination})

    async def withdraw(*args):
        return 0

    monkeypatch.setattr(migration.credential_bindings, "withdraw_asset_bindings", withdraw)
    await migration._delete_owned_resource(ORG, _spec("locations"), "700", destination)
    assert destination not in held.tables.rows[_spec("locations").table]
    assert map_id not in held.tables.rows[migration.MAP_TABLE]
    assert "rel-1" not in held.tables.rows[migration.RELATIONSHIPS_TABLE]
    assert held.calls == []


@pytest.mark.asyncio
async def test_reconciliation_records_a_held_deletion_without_failing_or_deleting(held, monkeypatch) -> None:
    source_map = SimpleNamespace(id="map-1", data={"source_id": "doc-1", "destination_id": "dest-1"})
    items: list[SimpleNamespace] = []
    audits: list = []

    async def count(*args, **kwargs):
        return 0

    async def query(table, **kwargs):
        if table == migration.MAP_TABLE:
            return SimpleNamespace(documents=[source_map])
        return SimpleNamespace(documents=[i for i in items if i.data["status"] == "delete_pending"])

    async def get(*args, **kwargs):
        return None

    async def upsert(table, row_id, data):
        items.append(SimpleNamespace(id=row_id, data=data))

    async def update(table, row_id, data):
        next(i for i in items if i.id == row_id).data.update(data)

    async def delete_owned(*args):
        raise migration.DeletionHeldForFileReview()

    async def audit(*args, **kwargs):
        audits.append(args)

    class Client:
        async def get_document(self, path):
            raise migration.ITGlueError("not found", status_code=404)

    monkeypatch.setattr(migration, "tables", SimpleNamespace(count=count, query=query, get=get, upsert=upsert, update=update))
    monkeypatch.setattr(migration, "_delete_owned_resource", delete_owned)
    monkeypatch.setattr(migration, "_write_audit", audit)

    result = await migration._reconcile_resource(Client(), "run-1", "itglue-42", ORG, _spec("documents"))

    assert result["deleted"] == 0
    assert items[0].data["status"] == "skipped"
    assert items[0].data["disposition"] == "deletion_held_for_file_review"
    assert audits == [] and held.calls == []


@pytest.mark.asyncio
async def test_a_remap_cannot_retire_a_prior_record_with_stored_files_while_held(held, monkeypatch) -> None:
    destination = stable_id(ORG, "documents", "900")
    held.tables.put(migration.MAP_TABLE, "org-map", {
        "organization_id": ORG, "resource_type": "organization", "source_id": "1", "source_organization_id": "1",
        "destination_id": ORG})
    resource_map = migration.source_map_id(ORG, "documents", "900")
    held.tables.put(migration.MAP_TABLE, resource_map, {
        "organization_id": ORG, "source_organization_id": "1", "resource_type": "documents", "source_id": "900",
        "destination_id": destination})
    held.tables.put(_spec("documents").table, destination, {"organization_id": ORG, "source_system": "itglue", "source_id": "900"})
    held.tables.put(migration.ATTACHMENTS_TABLE, "file-1", {"organization_id": ORG, "parent_id": destination})

    async def withdraw(*args):
        return 0

    monkeypatch.setattr(migration.credential_bindings, "withdraw_asset_bindings", withdraw)
    before = json.dumps(held.tables.rows, sort_keys=True)
    with pytest.raises(migration.DeletionHeldForFileReview):
        await migration._cleanup_repointed_organization_mapping(ORG, ["2"])
    assert json.dumps(held.tables.rows, sort_keys=True) == before
    assert held.calls == []


# ---- export recovery ---------------------------------------------------------------

@pytest.mark.asyncio
async def test_export_recovery_cannot_start_resume_or_transfer_while_held(held, monkeypatch) -> None:
    dispatched: list = []

    async def dispatch(*args, **kwargs):
        dispatched.append(args)

    monkeypatch.setattr(export_recovery, "_require_migration_operator", lambda: None)
    monkeypatch.setattr(export_recovery, "_dispatch", dispatch)
    monkeypatch.setattr(export_recovery, "_connection", Tripwire("connection", held.calls))
    for start in (export_recovery.docs_export_recovery_start, export_recovery.docs_export_recovery_resume):
        with pytest.raises(export_recovery.UserError, match="file recovery is paused"):
            await start("run-1")
    with pytest.raises(file_hold.FileHoldActive):
        await export_recovery._transfer_member("run-1", "g", {}, {}, None, None, b"")
    assert dispatched == [] and held.calls == []


@pytest.mark.asyncio
async def test_a_queued_recovery_step_pauses_with_its_checkpoint_intact(held, monkeypatch) -> None:
    state = {"status": "queued", "phase": "exports", "generation": "g", "groups": [{"target_org": ORG}],
             "export_index": 0, "file_index": 3, "export_id": "e-1", "cancel_requested": False}
    saved: list[dict] = []

    async def owned(run_id, generation):
        return dict(state)

    async def save(run_id, new_state):
        saved.append(dict(new_state))

    async def ready():
        return None

    monkeypatch.setattr(export_recovery, "_require_migration_operator", lambda: None)
    monkeypatch.setattr(export_recovery.assets, "require_ready", ready)
    monkeypatch.setattr(export_recovery, "_owned_state", owned)
    monkeypatch.setattr(export_recovery, "_save", save)
    monkeypatch.setattr(export_recovery, "_connection", Tripwire("connection", held.calls))

    result = await export_recovery.docs_export_recovery_step("run-1", "g")

    assert result["status"] == "cancelled" and "held" in result["last_error"]
    assert saved[-1]["file_index"] == 3 and saved[-1]["export_id"] == "e-1"
    assert held.calls == []


# ---- image descriptions ------------------------------------------------------------

@pytest.mark.parametrize("row", [
    _verified_image_row("23"),
    {"organization_id": ORG, "source_system": "bifrost", "file_kind": "attachment", "parent_type": "documents",
     "storage_location": "docs-attachments", "storage_path": f"{ORG}/native/a.png", "content_type": "image/png"},
])
def test_no_image_is_eligible_for_description_while_held(row) -> None:
    assert image_descriptions.eligible_image("ref", {**row, "content_type": "image/png"}, ORG) is None


@pytest.mark.asyncio
async def test_descriptions_read_no_row_cache_byte_or_model_and_queue_nothing(held) -> None:
    document = {"content": '<p>x</p><img src="bifrost-attachment:native-1"><img src="bifrost-attachment:img-2">'}
    budget = image_descriptions.ImageBudget.background(10)
    outcome = await image_descriptions.describe_document_images(document, ORG, budget)
    assert outcome.image_refs == 2
    assert outcome.descriptions == {} and outcome.pending == 0 and outcome.described == 0
    assert not outcome.credential_flagged
    assert held.calls == []
    candidate = image_descriptions._Candidate(ref="r", path=f"{ORG}/a.png", location="docs-content",
                                              content_type="image/png", sha256=None)
    with pytest.raises(file_hold.FileHoldActive):
        await image_descriptions._describe(candidate, b"\x89PNG", ORG, 1.0)
    assert held.calls == []


@pytest.mark.asyncio
async def test_inline_index_sync_indexes_text_without_describing_or_queueing(held, monkeypatch) -> None:
    calls = held.calls
    document = {"organization_id": ORG, "name": "Runbook", "content": '<p>Open the console</p><img src="bifrost-attachment:x">',
                "archived": False, "restricted": False, "source_system": "itglue", "source_id": "500"}
    stored: list[str] = []

    async def get(table, row_id, **_):
        assert table == indexing.DOCUMENTS_TABLE
        return SimpleNamespace(id=row_id, data=document)

    async def store(content, **kwargs):
        stored.append(content)

    monkeypatch.setattr(indexing, "tables", SimpleNamespace(get=get, upsert=Tripwire("pending", calls).upsert))
    monkeypatch.setattr(indexing, "knowledge", SimpleNamespace(store=store, delete=Tripwire("knowledge", calls).delete))
    monkeypatch.setattr(indexing, "_record_pending", Tripwire("pending", calls).record)

    result = await indexing.sync_document_index(ORG, "doc-1")

    assert calls == []
    assert result.indexed is True and result.described == 0 and result.pending_images == 0
    assert stored and "Open the console" in stored[0]


@pytest.mark.asyncio
async def test_the_scheduled_pickup_keeps_its_queue_and_reads_nothing(held, monkeypatch) -> None:
    async def organizations(organization_id):
        return [ORG]

    monkeypatch.setattr(indexing, "_pickup_organizations", organizations)
    monkeypatch.setattr(indexing, "tables", Tripwire("pending_queue", held.calls))
    monkeypatch.setattr(indexing, "sync_document_index", Tripwire("index", held.calls).sync)

    result = await indexing.docs_describe_pending_images()

    assert result["held"] is True and result["images_described"] == 0 and result["documents"] == 0
    assert held.calls == []


# ---- declared schema ---------------------------------------------------------------

def test_migration_items_declare_the_held_file_columns() -> None:
    tables = yaml.safe_load((ROOT / ".bifrost/tables.yaml").read_text())["tables"]
    items = next(t for t in tables.values() if t["name"] == "docs-migration-items")
    columns = {c["name"]: c["type"] for c in items["schema"]["columns"]}
    assert columns["held_file_count"] == "int" and columns["held_files"] == "json"
