import pytest

from modules.html_text import attachment_image_refs, html_to_text
from modules.indexing_core import project_document


def test_html_to_text_keeps_structure_and_drops_markup() -> None:
    html = (
        '<h2 style="color:red">VPN setup</h2>'
        '<p class="x">Open <b>Settings</b> &gt; <a href="https://example.test/vpn">Network</a>.</p>'
        "<ol><li>Click <i>Add</i></li><li>Choose IKEv2<ul><li>Use certificates</li></ul></li></ol>"
        "<table><tr><th>Field</th><th>Value</th></tr><tr><td>Server</td><td>vpn.example.test</td></tr></table>"
        "<script>alert('x')</script><style>p{}</style>"
    )

    assert html_to_text(html) == (
        "## VPN setup\n"
        "\n"
        "Open Settings > Network.\n"
        "\n"
        "1. Click Add\n"
        "2. Choose IKEv2\n"
        "  - Use certificates\n"
        "\n"
        "| Field | Value |\n"
        "| Server | vpn.example.test |"
    )


def test_html_to_text_inlines_descriptions_and_neutral_placeholders() -> None:
    html = (
        '<p>Step 1 <img src="bifrost-attachment:img-1" alt="ignored when described"></p>'
        '<p><img data-src="bifrost-attachment:img-2" alt="Network map"></p>'
        '<p><img src="bifrost-attachment:img-3"><img src="https://cdn.example.test/a.png" alt="External [logo]"></p>'
    )

    text = html_to_text(html, {"img-1": "Windows Settings > Network & Internet > VPN [Add a VPN]"})

    assert "Step 1 [Screenshot: Windows Settings > Network & Internet > VPN (Add a VPN)]" in text
    assert "[Image: Network map]" in text
    assert "[Image] [Image: External (logo)]" in text
    assert "bifrost-attachment" not in text
    assert attachment_image_refs(html) == ["img-1", "img-2", "img-3"]


def test_block_markup_inside_table_cells_stays_on_its_row() -> None:
    html = (
        "<table><tbody>"
        "<tr><td><p>Server</p></td><td><p>vpn.example.test</p><br><ul><li>backup</li></ul></td></tr>"
        "<tr><td><h3>Port</h3></td><td>443</td></tr>"
        "</tbody></table><p>After</p>"
    )

    assert html_to_text(html) == (
        "| Server | vpn.example.test backup |\n"
        "| Port | 443 |\n"
        "\n"
        "After"
    )


def test_plain_text_passes_through_with_its_lines() -> None:
    assert html_to_text("Line one\n\n\n\n- item  \n") == "Line one\n\n- item"
    assert attachment_image_refs("no images") == []


@pytest.mark.descriptions_released
def test_secret_checks_cover_markup_and_inlined_descriptions() -> None:
    row = {
        "organization_id": "org-a",
        "source_system": "itglue",
        "source_id": "source-1",
        "name": "Portal",
        "content": '<p>Sign in <img src="bifrost-attachment:img-1"></p>',
        "restricted": False,
    }
    clean = project_document(row, organization_id="org-a", document_id="document-1")
    assert clean.entry is not None
    assert clean.entry.content == "Sign in [Image]"

    leaked = project_document(
        row,
        organization_id="org-a",
        document_id="document-1",
        image_descriptions={"img-1": "Login page. Password: Hunter22-secret"},
    )
    assert leaked.entry is None
    assert leaked.reason == "sensitive_content"

    in_markup = project_document(
        {**row, "content": '<a href="https://x.test/?api_key=sample">portal</a>'},
        organization_id="org-a",
        document_id="document-1",
    )
    assert in_markup.entry is None
    assert in_markup.reason == "sensitive_content"


def test_empty_markup_is_not_indexed() -> None:
    decision = project_document(
        {"organization_id": "org-a", "source_id": "s", "restricted": False, "content": "<p> </p><div></div>"},
        organization_id="org-a",
        document_id="document-1",
    )
    assert decision.entry is None
    assert decision.reason == "missing_content"


def test_held_projection_ignores_image_markup_and_supplied_descriptions() -> None:
    decision = project_document(
        {"organization_id": "org-a", "source_id": "s", "restricted": False,
         "content": '<p>Sign in <img src="bifrost-attachment:img-1" alt="alt text"></p>'},
        organization_id="org-a",
        document_id="document-1",
        image_descriptions={"img-1": "unused description"},
    )
    assert decision.entry is not None
    assert decision.entry.content == "Sign in"


@pytest.mark.descriptions_released
def test_image_placeholder_does_not_split_sensitive_text() -> None:
    decision = project_document(
        {"organization_id": "org-a", "source_id": "s", "restricted": False,
         "content": '<p>Pass<img src="bifrost-attachment:img-1">word: example-only</p>'},
        organization_id="org-a", document_id="document-1",
    )
    assert decision.entry is None
    assert decision.reason == "sensitive_content"
