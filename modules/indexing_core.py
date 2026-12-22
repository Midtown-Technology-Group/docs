"""Safe, deterministic projection of Bifrost Docs rows into knowledge entries.

Knowledge has organization scoping but no document-row ACL.  This module is
therefore deliberately conservative: only non-restricted, non-archived document
rows with a stable source citation can be indexed, and an indication of secret
material rejects the entire row rather than attempting to redact it.
"""

from __future__ import annotations

import re
from collections.abc import Mapping
from dataclasses import dataclass
from html.parser import HTMLParser
from typing import Any

from modules import file_hold
from modules.html_text import attachment_id_from_src, looks_like_html, safe_inline_text


DOCUMENT_NAMESPACE = "bifrost-docs-documents"
KEY_PREFIX = "bifrost-docs:documents"

_SENSITIVE_KEY_PARTS = frozenset(
    {
        "access_token",
        "api_key",
        "authorization",
        "bearer_token",
        "client_secret",
        "credential",
        "encrypted_client_secret",
        "password",
        "private_key",
        "refresh_token",
        "secret",
        "secret_ciphertext",
        "secret_nonce",
        "token",
        "totp",
        "totp_secret",
    }
)
_SENSITIVE_KEY_FRAGMENTS = (
    "api_key",
    "authorization",
    "credential",
    "password",
    "private_key",
    "secret",
    "token",
    "totp",
)
_SENSITIVE_CONTENT = re.compile(
    r"(?:"
    r"-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----"
    r"|(?<!\d)\d{6}(?:-\d{6}){7}(?!\d)"  # BitLocker recovery key
    r"|\b(?:api[ _-]?key|client[ _-]?secret|password|refresh[ _-]?token|"
    r"access[ _-]?token|totp(?:[ _-]?secret)?)\s*(?::|=|is)\s*\S{6,}"
    r"|\b(?:authorization\s*:\s*bearer|bearer)\s+[A-Za-z0-9._~+/-]{12,}"
    r")",
    re.IGNORECASE,
)

_HIDDEN_HTML = frozenset({"head", "script", "style", "template", "noscript", "iframe", "object", "svg", "title", "math"})
_HTML_BLOCKS = frozenset({
    "address", "article", "aside", "blockquote", "br", "caption", "dd", "div", "dl", "dt",
    "figcaption", "figure", "footer", "h1", "h2", "h3", "h4", "h5", "h6", "header", "hr",
    "li", "main", "ol", "p", "pre", "section", "table", "tr", "ul",
})


class _KnowledgeHTMLParser(HTMLParser):
    """Extract body text without copying HTML attributes or fetching resources."""

    def __init__(self) -> None:
        super().__init__()
        self.parts: list[str] = []
        self.hidden: list[str] = []
        self.in_cell = False
        self.images: dict[int, str | None] = {}

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag in _HIDDEN_HTML:
            self.hidden.append(tag)
        elif not self.hidden:
            if tag == "img" and not file_hold.image_descriptions_held():
                attributes = dict(attrs)
                self.images[len(self.parts)] = attachment_id_from_src(
                    attributes.get("src")
                ) or attachment_id_from_src(attributes.get("data-src"))
                self.parts.append("")
            elif tag in {"td", "th"}:
                self.in_cell = True
            elif tag in _HTML_BLOCKS:
                self.parts.append(" " if self.in_cell else "\n")

    def handle_endtag(self, tag: str) -> None:
        if self.hidden:
            if tag == self.hidden[-1]:
                self.hidden.pop()
        elif tag in _HTML_BLOCKS:
            self.parts.append(" " if self.in_cell else "\n")
        elif tag in {"td", "th"}:
            self.in_cell = False
            self.parts.append("\t")

    def handle_data(self, data: str) -> None:
        if not self.hidden:
            self.parts.append(re.sub(r"\s+", " ", data))

    def with_images(self, descriptions: Mapping[str, str]) -> str:
        # Add only reviewed descriptions or neutral placeholders, never HTML attributes.
        for position, ref in self.images.items():
            description = safe_inline_text(descriptions.get(ref, ""), 2_000) if ref else ""
            self.parts[position] = f" [Screenshot: {description}] " if description else " [Image] "
        return self.text()

    def text(self) -> str:
        lines = []
        for line in "".join(self.parts).splitlines():
            columns = line.rstrip(" ").removesuffix("\t").split("\t")
            cells = [" ".join(column.split()) for column in columns]
            if any(cells):
                lines.append(" | ".join(cells))
        return "\n".join(lines)



@dataclass(frozen=True)
class KnowledgeEntry:
    """The only safe data shape passed to the Bifrost knowledge SDK."""

    namespace: str
    key: str
    content: str
    metadata: dict[str, str]


@dataclass(frozen=True)
class IndexDecision:
    """A projected entry, or a non-sensitive reason it was rejected."""

    entry: KnowledgeEntry | None
    reason: str | None = None


def contains_secret_like_text(value: Any) -> bool:
    """Return whether plain text has a credential-shaped value."""
    return bool(_SENSITIVE_CONTENT.search(str(value or "")))


def document_key(organization_id: str, document_id: str) -> str:
    """Return the durable key for one ``docs-documents`` row.

    ``document_id`` is the solution's stable destination ID, so migration
    upserts and deletes can address the exact same knowledge document without
    relying on mutable titles or source metadata.
    """
    org = str(organization_id or "").strip()
    document = str(document_id or "").strip()
    if not org or not document:
        raise ValueError("organization_id and document_id are required")
    return f"{KEY_PREFIX}:{org}:{document}"


def _is_truthy(value: Any) -> bool:
    return value is True or (
        isinstance(value, str) and value.strip().casefold() in {"true", "1", "yes"}
    )


def _contains_sensitive_data(value: Any, depth: int = 0) -> bool:
    """Reject nested row data containing a secret-shaped key or value.

    A deep/unexpected payload is rejected rather than trusted. ``raw`` is not
    indexed, but is still inspected so a future projection change cannot make a
    known sensitive source row indexable by accident.
    """
    if depth > 12:
        return True
    if isinstance(value, Mapping):
        for key, nested in value.items():
            normalized = str(key).casefold().replace("-", "_").replace(" ", "_")
            if (
                normalized in _SENSITIVE_KEY_PARTS
                or any(fragment in normalized for fragment in _SENSITIVE_KEY_FRAGMENTS)
            ):
                return True
            if _contains_sensitive_data(nested, depth + 1):
                return True
        return False
    if isinstance(value, (list, tuple, set)):
        return any(_contains_sensitive_data(item, depth + 1) for item in value)
    return False


def _display_source_system(source_system: str) -> str:
    if source_system.casefold() == "itglue":
        return "IT Glue"
    if source_system.casefold() == "bifrost":
        return "Bifrost"
    return source_system


def _native_ticket_citation(source_refs: Any) -> str:
    """Return a bounded, citation-only rendering of trusted native ticket refs."""
    if not isinstance(source_refs, (list, tuple)):
        return ""
    citations: list[str] = []
    for ref in source_refs[:3]:
        if not isinstance(ref, Mapping):
            continue
        ticket_id = str(ref.get("ticket_id") or "").strip()
        ticket_url = str(ref.get("ticket_url") or "").strip()
        if (
            not ticket_id
            or not ticket_url
            or contains_secret_like_text(ticket_id)
            or contains_secret_like_text(ticket_url)
        ):
            continue
        citations.append(f"ticket {ticket_id[:200]}: {ticket_url[:500]}")
    return "; ".join(citations)


def document_source_html(data: Mapping[str, Any]) -> str:
    """Return the stored body that indexing converts to text."""
    return str(data.get("content") or "").strip()


def project_document(
    data: Mapping[str, Any],
    *,
    organization_id: str,
    document_id: str,
    image_descriptions: Mapping[str, str] | None = None,
) -> IndexDecision:
    """Return a safe index entry for one scoped document row, or reject it.

    The indexed content is clean text converted from the stored HTML.
    ``image_descriptions`` maps ``bifrost-attachment`` row IDs to vision-model
    descriptions that replace those images in the text.  The secret checks run
    on the stored HTML (so markup-only secrets such as a credential in a link
    still reject the row) and on the final text, which covers every inlined
    description. Search re-validation checks the visible text without AI.
    While held, even explicitly supplied descriptions are ignored.
    """
    target_org = str(organization_id or "").strip()
    row_org = str(data.get("organization_id") or "").strip()
    if not target_org or row_org != target_org:
        return IndexDecision(None, "organization_mismatch")
    # Matches the table policies: only an explicit ``restricted: false`` is open.
    if data.get("restricted") is not False:
        return IndexDecision(None, "restricted")
    if _is_truthy(data.get("archived")):
        return IndexDecision(None, "archived")
    source_system = str(data.get("source_system") or "itglue").strip() or "itglue"
    status = str(data.get("status") or "").casefold()
    if status in {"draft", "archived", "restricted"}:
        return IndexDecision(None, "not_published")
    # Native material stays outside knowledge until a Docs Admin explicitly
    # publishes it.  Imported rows predate native publication lifecycle and
    # retain their established eligibility behavior.
    if source_system.casefold() == "bifrost" and status != "published":
        return IndexDecision(None, "not_published")
    source_id = str(data.get("source_id") or "").strip()
    if not source_id:
        return IndexDecision(None, "missing_source_id")
    if _contains_sensitive_data(data):
        return IndexDecision(None, "sensitive_data")

    content = document_source_html(data)
    # Keep live target identifiers out of the shared knowledge index.
    content = re.sub(r"""\sdata-docs-record\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)""", "", content, flags=re.I)
    if not content:
        return IndexDecision(None, "missing_content")
    title = str(data.get("name") or "Untitled document").strip() or "Untitled document"
    if contains_secret_like_text(content) or contains_secret_like_text(title):
        return IndexDecision(None, "sensitive_content")
    if looks_like_html(content):
        parser = _KnowledgeHTMLParser()
        try:
            parser.feed(content)
            parser.close()
        except AssertionError:
            # HTMLParser raises for malformed marked sections. Fail closed so a
            # bad row cannot block an index repair page or retain its old entry.
            return IndexDecision(None, "invalid_html")
        content = parser.text()
        if not content and not any(parser.images.values()):
            return IndexDecision(None, "missing_content")
        if contains_secret_like_text(content.replace(" | ", " ")):
            return IndexDecision(None, "sensitive_content")
        # Check the unadorned text first so an image cannot split a sensitive phrase.
        if parser.images:
            content = parser.with_images(image_descriptions or {})
            if contains_secret_like_text(content.replace(" | ", " ")):
                return IndexDecision(None, "sensitive_content")
    citation = f"{_display_source_system(source_system)} document {source_id}: {title}"
    if source_system.casefold() == "bifrost":
        ticket_citation = _native_ticket_citation(data.get("source_refs"))
        if ticket_citation:
            citation = f"{citation}; {ticket_citation}"
    metadata = {
        "product": "bifrost-docs",
        "resource_type": "document",
        "organization_id": target_org,
        "document_id": str(document_id),
        "source_system": source_system,
        "source_id": source_id,
        "source_updated_at": str(data.get("source_updated_at") or ""),
        "title": title,
        "citation": citation,
    }
    return IndexDecision(
        KnowledgeEntry(
            namespace=DOCUMENT_NAMESPACE,
            key=document_key(target_org, document_id),
            content=content,
            metadata=metadata,
        )
    )
