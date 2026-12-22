import asyncio
import base64
from types import SimpleNamespace

import pytest

from functions import exports
from modules import assets, docs_access, docs_secrets
from modules import runbook_html as rb

from test_exports import KEYRING, FakeDirectory, FakeFiles, FakeTables, FakeWorkflows, _caller, _zip

PNG = b"\x89PNG\r\n\x1a\nimage-bytes"


def _seed():
    password = {"organization_id": "org-a", "name": "VPN admin", "username": "admin", "restricted": False, "has_password": True, "folder_id": "pf-1"}
    password.update(docs_secrets.encrypt_with(KEYRING, "org-a", "docs-passwords", "pw-1", {"password": "hunter2", "notes": "secret note"}))
    return {
        "docs-documents": {
            "doc-1": {"organization_id": "org-a", "name": "Onboarding", "folder_id": "f-2", "owner": "Ops & IT", "restricted": False, "source_updated_at": "2026-10-04T10:00:00Z",
                      "content": '<h2>Steps</h2><ol class="docs-steps"><li>Plug in</li><li>Power on</li></ol>'
                                 '<p onclick="steal()">Hello <img src="bifrost-attachment:att-1" alt="Rack" onerror="x()"></p>'
                                 '<script>window.pwned = 1</script><style>body{display:none}</style><iframe src="https://evil.test"></iframe>'
                                 '<a href="javascript:alert(1)">bad link</a><a href="https://vendor.test/kb">good link</a>'
                                 '<form action="https://evil.test"><input name="q"><p>inside form</p></form>'
                                 '<table><thead><tr><th>Port</th></tr></thead><tbody><tr><td colspan="2">443</td></tr></tbody></table>'},
            "doc-2": {"organization_id": "org-a", "name": "Secret plan", "restricted": True, "content": "<p>classified</p>"},
            "doc-3": {"organization_id": "org-a", "name": "Old doc", "restricted": False, "archived": True, "content": "<p>archived body</p>"},
            "doc-4": {"organization_id": "org-a", "name": "Plain notes", "restricted": False, "content": "Line one\nLine 2 < 3 & 4"},
            "doc-b": {"organization_id": "org-b", "name": "Beta backups", "restricted": False, "content": "<p>Nightly</p>"},
        },
        "docs-document-folders": {
            "f-1": {"organization_id": "org-a", "name": "Procedures", "restricted": False},
            "f-2": {"organization_id": "org-a", "name": "Network", "parent_id": "f-1", "restricted": False},
            "f-x": {"organization_id": "org-a", "name": "Hidden folder", "restricted": True},
        },
        "docs-password-folders": {"pf-1": {"organization_id": "org-a", "name": "Infrastructure", "restricted": False}},
        assets.ASSETS_TABLE: {
            "cfg-1": {"organization_id": "org-a", "name": "FW01", "flexible_asset_type_id": assets.CONFIGURATION_TYPE_ID, "traits": {"hostname": "fw01", "primary_ip": "10.0.0.1", "warranty_expires_at": "2027-03-01"}},
            "cfg-2": {"organization_id": "org-a", "name": "Retired", "is_enabled": False, "flexible_asset_type_id": assets.CONFIGURATION_TYPE_ID, "traits": {}},
            "fa-1": {"organization_id": "org-a", "flexible_asset_type_id": "type-1", "name": "Veeam", "restricted": False,
                     "traits": {"vendor": "Veeam", "nightly": True, "secret": "TOPSECRET", "notes": "<p>Runs at <b>2am</b></p>"}},
        },
        "docs-locations": {"loc-1": {"organization_id": "org-a", "name": "HQ", "address_1": "1 Main St", "city": "Austin", "region": "TX"}},
        "docs-passwords": {"pw-1": password},
        "docs-ssl-certificates": {"ssl-1": {"organization_id": "org-a", "name": "www", "host": "www.example.com", "certificate": "-----BEGIN CERTIFICATE-----PEMDATA", "restricted": False}},
        "docs-flexible-asset-types": {assets.CONFIGURATION_TYPE_ID: {"organization_id": None, "name": "Configurations", "fields": [
            {"key": "hostname", "name": "Hostname", "type": "Text"},
            {"key": "primary_ip", "name": "Primary IP", "type": "Text"},
            {"key": "warranty_expires_at", "name": "Warranty expires", "type": "Date"},
        ]}, "type-1": {"organization_id": "org-a", "name": "Backup", "fields": [
            {"key": "vendor", "name": "Vendor", "type": "Text"},
            {"name": "Schedule", "type": "Header"},
            {"key": "nightly", "name": "Nightly", "type": "Checkbox"},
            {"key": "secret", "name": "Admin password", "type": "Password"},
            {"key": "notes", "name": "Notes", "type": "Textbox"},
        ]}},
        "docs-attachments": {
            "att-1": {"organization_id": "org-a", "parent_type": "documents", "parent_id": "doc-1", "file_name": "rack.png", "content_type": "image/png",
                      "size_bytes": len(PNG), "storage_location": "docs-content", "storage_path": "org-a/rack.png", "restricted": False},
        },
    }


@pytest.fixture
def env(monkeypatch):
    store = FakeTables(_seed())
    storage = FakeFiles({("docs-content", "org-a/rack.png"): PNG})
    runner = FakeWorkflows()
    monkeypatch.setattr(exports, "tables", store)
    monkeypatch.setattr(exports, "files", storage)
    monkeypatch.setattr(exports, "workflows", runner)
    monkeypatch.setattr(exports, "organizations", FakeDirectory())

    async def load():
        raise AssertionError("runbooks never load the secret keyring")
    monkeypatch.setattr(exports, "load_keyring", load)
    _caller(monkeypatch, org="provider", provider=True)
    return SimpleNamespace(tables=store, files=storage, workflows=runner)


def _finish(env):
    for _ in range(40):
        ref, payload = env.workflows.calls[-1]
        assert ref == exports.RUNBOOK_STEP_REF
        result = asyncio.run(exports.docs_runbook_step(**payload))
        if result["status"] != "running":
            return result
    raise AssertionError("runbook did not finish")


def _html(env, runbook_id):
    data = env.tables.rows["docs-exports"][runbook_id]
    return env.files.stored[(exports.EXPORT_LOCATION, data["file_path"])].decode()


def _generate(env, organization_ids=("org-a",), **kwargs):
    started = asyncio.run(exports.docs_runbook_start(list(organization_ids), **kwargs))
    assert started["format"] == "runbook" and started["status"] == "queued"
    assert _finish(env)["status"] == "completed"
    return started["id"], _html(env, started["id"])


# ---------------------------------------------------------------- HTML builder


def test_sanitizer_strips_active_content_and_keeps_structure():
    images = {"att-1": {"src": "data:image/png;base64,AAAA"}}
    html = rb.sanitize_html(_seed()["docs-documents"]["doc-1"]["content"], images, id_prefix="d-")
    for forbidden in ("<script", "pwned", "<style", "<iframe", "evil.test", "javascript:", "onclick", "onerror", "<form", "<input"):
        assert forbidden not in html
    assert '<ol class="docs-steps"><li>Plug in</li>' in html
    assert '<img src="data:image/png;base64,AAAA" alt="Rack">' in html
    assert '<a href="https://vendor.test/kb">good link</a>' in html and "<a>bad link</a>" in html
    assert "<p>inside form</p>" in html
    assert '<thead><tr><th>Port</th></tr></thead>' in html and '<td colspan="2">443</td>' in html
    # External images are never fetched; unclosed tags are closed.
    assert "image not embedded" in rb.sanitize_html('<img src="https://cdn.test/x.png" alt="Logo">')
    assert rb.sanitize_html("<div><p>open") == "<div><p>open</p></div>"
    assert rb.sanitize_html('<a href=" JaVaScRiPt:alert(1)">x</a><svg><script>1</script></svg>ok') == "<a>x</a>ok"


def test_runbook_keeps_task_state_and_callouts_without_live_inputs():
    html = rb.sanitize_html(
        '<aside data-callout="note"><h4>Verify</h4><ul>'
        '<li data-type="taskItem" data-checked="true"><input type="checkbox" checked>Done</li>'
        '<li data-type="taskItem" data-checked="false"><input type="checkbox">Next</li></ul></aside>'
    )
    assert html == "<aside><h4>Verify</h4><ul><li>☑ Done</li><li>☐ Next</li></ul></aside>"


def test_omitted_images_render_placeholders():
    html = rb.sanitize_html('<img src="bifrost-attachment:a"><img src="bifrost-attachment:b">', {"a": {"omitted": "big.png", "reason": "limit"}})
    assert "[image omitted: big.png]" in html and "[image unavailable: image]" in html and "<img" not in html


def test_asset_fields_follow_type_definitions_and_hide_protected_values():
    fields = rb.asset_record_fields({"vendor": "Veeam", "nightly": True, "secret": "TOPSECRET", "notes": "<p>x</p>", "extra_info": "kept", "api_password": "nope"},
                                    _seed()["docs-flexible-asset-types"]["type-1"]["fields"])
    labels = [label for label, _, _ in fields]
    assert labels == ["Vendor", "\x00Schedule", "Nightly", "Notes", "Extra info"]
    assert ("Nightly", "Yes", False) in fields
    assert "TOPSECRET" not in str(fields) and "nope" not in str(fields)


# ---------------------------------------------------------------- job


def test_runbook_html_is_standalone_paginated_and_complete(env):
    runbook_id, html = _generate(env)
    assert html.startswith("<!doctype html>")
    # One file, no external requests: inline CSS, embedded image, no remote src/href for resources.
    assert "<link" not in html and "<script" not in html.replace('onclick="window.print()"', "")
    assert f"data:image/png;base64,{base64.b64encode(PNG).decode()}" in html
    assert "src=\"http" not in html
    # Print structure.
    for css in ("@page", "break-before: page", "break-inside: avoid", "display: table-header-group", "max-width: 100%", "color-scheme: light"):
        assert css in html
    assert "Print / Save as PDF" in html and ".toolbar { display: none !important; }" in html
    # Title page, org cover, contents with in-page anchors.
    assert "Owner Ops &amp; IT" in html
    assert "IT documentation runbook" in html and "Requested by Pat" in html
    assert '<nav class="toc" aria-label="provider name contents">' not in html
    assert 'aria-label="Alpha Co contents"' in html
    assert 'href="#rb-org-a-doc-doc-1"' in html and 'id="rb-org-a-doc-doc-1"' in html
    # Document: folder path, title, updated date, body; plain text is escaped.
    assert "Procedures / Network" in html and "Onboarding" in html and "Updated Oct 4, 2026" in html
    assert "Line one\nLine 2 &lt; 3 &amp; 4" in html
    assert "<script>window.pwned" not in html and "javascript:" not in html
    # Sections in order with records as label/value blocks.
    order = [html.index(f'id="rb-org-a-{kind}"') for kind in ("documents", "locations", "passwords", "ssl_certificates", "flexible_assets")]
    assert order == sorted(order)
    assert "<dt>Hostname</dt><dd>fw01</dd>" in html and "<dt>Warranty expires</dt><dd>Mar 1, 2027</dd>" in html
    assert "Retired" not in html and "Old doc" not in html
    assert "1 Main St\nAustin, TX" in html
    # Passwords: metadata only.
    assert "VPN admin" in html and "<dt>Folder</dt><dd>Infrastructure</dd>" in html
    assert "hunter2" not in html and "secret note" not in html and "ciphertext" not in html
    # SSL: no PEM. Custom assets grouped by type with traits per field definitions.
    assert "www.example.com" in html and "PEMDATA" not in html and "BEGIN CERTIFICATE" not in html
    assert '<h3 class="group-title" id="rb-org-a-flexible_assets-Backup">Backup</h3>' in html
    assert "<dt>Nightly</dt><dd>Yes</dd>" in html and "<b>2am</b>" in html and "TOPSECRET" not in html
    row = env.tables.rows["docs-exports"][runbook_id]
    assert row["file_name"].startswith("Runbook - Alpha Co - ") and row["file_name"].endswith(".html")
    assert row["images_included"] == 1 and row["images_omitted"] == 0
    assert not [key for key in env.files.stored if "/parts/" in key[1]]
    assert len(env.tables.audit("runbook.requested")) == 1 and len(env.tables.audit("runbook.completed")) == 1


def test_restricted_rows_only_for_docs_administrators(env, docs_roles):
    _, admin_html = _generate(env)
    assert "Secret plan" in admin_html
    docs_roles.members = {"role-admin": set(), "role-editor": set(), "role-reader": {"user-1"}}
    _, reader_html = _generate(env)
    assert "Secret plan" not in reader_html and "classified" not in reader_html and "Hidden folder" not in reader_html
    assert "Onboarding" in reader_html


@pytest.mark.parametrize(("effective_id", "expected_name"), [("user-1", "Pat"), ("run-as", None)])
def test_runbook_requester_attribution(env, monkeypatch, effective_id, expected_name):
    monkeypatch.setattr(exports.context, "original_user_id", "user-1", raising=False)
    monkeypatch.setattr(exports.context, "user_id", effective_id)

    runbook_id, html = _generate(env)

    row = env.tables.rows["docs-exports"][runbook_id]
    assert (row["requested_by"], row["requested_by_name"]) == ("user-1", expected_name)
    [event] = env.tables.audit("runbook.requested")
    assert (event["actor"], event["actor_name"]) == ("user-1", expected_name)
    if expected_name is None:
        assert "Requested by" not in html
    else:
        assert f"Requested by {expected_name}" in html


def test_restricted_image_is_not_embedded_for_non_admins(env, docs_roles):
    env.tables.rows["docs-attachments"]["att-1"]["restricted"] = True
    docs_roles.members = {"role-admin": set(), "role-editor": {"user-1"}, "role-reader": set()}
    runbook_id, html = _generate(env)
    assert "base64," + base64.b64encode(PNG).decode() not in html
    assert "[image unavailable: rack.png]" in html
    assert env.tables.rows["docs-exports"][runbook_id]["images_omitted"] == 1


def test_image_cap_replaces_images_with_placeholders(env, monkeypatch):
    monkeypatch.setattr(exports, "RUNBOOK_MAX_IMAGES_BYTES", 4)
    runbook_id, html = _generate(env)
    assert "[image omitted: rack.png]" in html and "data:image/png" not in html
    assert "1 image was not embedded" in html
    assert env.tables.rows["docs-exports"][runbook_id]["images_omitted"] == 1


def test_customer_reader_limited_to_own_organization_and_granted_kinds(env, monkeypatch, docs_roles, docs_grants):
    docs_roles.members = {"role-admin": set(), "role-editor": set(), "role-reader": {"user-1"}}
    docs_grants.type_keys = ["documents"]
    _caller(monkeypatch, org="org-a")
    with pytest.raises(exports.UserError, match="organizations you can see"):
        asyncio.run(exports.docs_runbook_start(["org-a", "org-b"]))
    _, html = _generate(env)
    assert "Onboarding" in html and "FW01" not in html and "VPN admin" not in html and "Veeam" not in html


def test_runbooks_need_a_docs_role(env, docs_roles):
    docs_roles.members = {"role-admin": set(), "role-editor": set(), "role-reader": set()}
    with pytest.raises(exports.UserError, match="Bifrost Docs role"):
        asyncio.run(exports.docs_runbook_start(["org-a"]))
    with pytest.raises(exports.UserError, match="Bifrost Docs role"):
        asyncio.run(exports.docs_runbook_list())


def test_non_admins_see_only_their_own_runbooks(env, monkeypatch, docs_roles):
    mine_admin, _ = _generate(env)
    docs_roles.members = {"role-admin": set(), "role-editor": set(), "role-reader": {"user-1", "user-2"}}
    _caller(monkeypatch, org="provider", provider=True, user="user-2")
    theirs, _ = _generate(env, ["org-b"])
    listed = asyncio.run(exports.docs_runbook_list())
    assert [item["id"] for item in listed["runbooks"]] == [theirs] and listed["is_admin"] is False
    with pytest.raises(exports.UserError, match="Runbook not found"):
        asyncio.run(exports.docs_runbook_download(mine_admin))
    with pytest.raises(exports.UserError, match="Runbook not found"):
        asyncio.run(exports.docs_runbook_delete(mine_admin))
    assert asyncio.run(exports.docs_runbook_download(theirs))["file_name"].startswith("Runbook - Beta LLC")
    [event] = env.tables.audit("runbook.download_link_issued")
    assert event["organization_id"] == "org-b" and event["entity_type"] == "runbook"
    assert not env.tables.audit("runbook.downloaded")
    # A Docs administrator sees every runbook.
    docs_roles.members["role-admin"] = {"user-1"}
    _caller(monkeypatch, org="provider", provider=True, user="user-1")
    assert {item["id"] for item in asyncio.run(exports.docs_runbook_list())["runbooks"]} == {mine_admin, theirs}
    asyncio.run(exports.docs_runbook_delete(theirs))
    assert theirs not in env.tables.rows["docs-exports"]
    assert len(env.tables.audit("runbook.deleted")) == 1


def test_zip_exports_and_runbooks_stay_separate(env):
    runbook_id, _ = _generate(env)
    export = asyncio.run(exports.docs_export_start(["org-a"], ["documents"]))
    assert env.workflows.calls[-1][0] == exports.STEP_REF
    assert asyncio.run(exports.docs_export_step(**env.workflows.calls[-1][1]))["status"] == "completed"
    assert "Alpha-Co/documents.csv" in _zip(env, export["id"]).namelist()
    assert [item["id"] for item in asyncio.run(exports.docs_export_list())["exports"]] == [export["id"]]
    assert [item["id"] for item in asyncio.run(exports.docs_runbook_list())["runbooks"]] == [runbook_id]
    with pytest.raises(exports.UserError, match="Export not found"):
        asyncio.run(exports.docs_export_download(runbook_id))
    with pytest.raises(exports.UserError, match="Runbook not found"):
        asyncio.run(exports.docs_runbook_download(export["id"]))


def test_runbook_steps_resume_and_reject_stale_generations(env, monkeypatch):
    monkeypatch.setattr(exports, "STEP_BUDGET_SECONDS", 0)
    monkeypatch.setattr(exports, "RUNBOOK_PAGE_SIZES", {"documents": 1})
    started = asyncio.run(exports.docs_runbook_start(["org-a", "org-b"], ["documents", "passwords"]))
    first = env.workflows.calls[-1][1]
    assert asyncio.run(exports.docs_runbook_step(**first))["status"] == "running"
    assert asyncio.run(exports.docs_runbook_step(**first))["status"] == "superseded"
    # A zip step never advances a runbook (and vice versa).
    assert asyncio.run(exports.docs_export_step(**env.workflows.calls[-1][1]))["status"] == "superseded"
    # Fail mid-way (after a few checkpointed pages), then resume from the checkpoint.
    monkeypatch.setattr(exports, "STEP_BUDGET_SECONDS", 240)
    original = env.files.write
    writes = []

    async def flaky(*args, **kwargs):
        writes.append(args[0])
        if len(writes) > 3:
            raise RuntimeError("storage down")
        return await original(*args, **kwargs)
    env.files.write = flaky
    assert asyncio.run(exports.docs_runbook_step(**env.workflows.calls[-1][1]))["status"] == "failed"
    row = env.tables.rows["docs-exports"][started["id"]]
    assert row["status"] == "failed" and "runbook stopped unexpectedly" in row["error"]
    assert row["state"]["task_index"] > 0 and row["state"]["parts"]
    env.files.write = original
    asyncio.run(exports.docs_runbook_resume(started["id"]))
    assert _finish(env)["status"] == "completed"
    html = _html(env, started["id"])
    assert html.count('class="document"') == 4  # Onboarding, Secret plan, Plain notes, Beta backups
    assert html.index("Alpha Co contents") < html.index("Beta LLC contents")
    assert "Runbook - 2 organizations - " in env.tables.rows["docs-exports"][started["id"]]["file_name"]


def test_folder_and_asset_type_filters(env):
    _, html = _generate(env, folder_ids=["org-a:f-1"], asset_type_ids=["org-a:none"])
    assert "Onboarding" in html  # f-2 is inside f-1
    assert "Plain notes" not in html and "Veeam" not in html
    assert docs_access.READER_ROLE == "Bifrost Docs Reader"
