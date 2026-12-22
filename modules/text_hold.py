"""Pre-ingestion hold for IT Glue records whose text looks like it carries a credential.

IT Glue password records are never read, but people also paste passwords and
BitLocker recovery keys into notes, document bodies, text fields and titles.
The importer copies those as they are, into rows every Docs role can read and
into search. ``scan_row`` checks the exact row about to be saved; the importer
skips a flagged record and reports it for cleanup in IT Glue.

Only signal names leave this module. Matched text, record names and field
names are never returned, logged or stored.

This is a pattern check, not a classifier. It prefers holding a harmless
record to importing a credential, and an unlabelled secret can still pass.
"""

from __future__ import annotations

import re
from collections.abc import Iterator, Mapping
from html import unescape
from typing import Any

HELD_DISPOSITION = "held_for_credential_review"

_LABEL = r"(?:passwords?|passwd|passphrase|passcode|pwd|pw|psk|pre-?shared[ _-]?key|wi-?fi[ _-]?key|wpa[23]?[ _-]?key|network[ _-]?key|recovery[ _-]?key)"
_SEPARATOR = r"\s*(?:is\b|[:=\-\u2013])\s*"
# A value after "password:" that says where the password is, not what it is.
_PLACEHOLDERS = frozenset({
    "see", "in", "n/a", "na", "none", "stored", "saved", "keeper", "itglue", "it", "glue", "vault", "tbd", "unknown", "blank", "[redacted]",
})
_LABELLED = re.compile(rf"(?i)(?<![a-z0-9]){_LABEL}\s*[:=]\s*([^\s<>]{{4,}})")
_SIGNALS: dict[str, re.Pattern[str]] = {
    # Eight groups; six or seven also counts, for a key cut short.
    "bitlocker_key": re.compile(r"(?<!\d)\d{6}(?:\s*[-\u2010-\u2015 ]\s*\d{6}){5,7}(?!\d)"),
    "private_key": re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY"),
    "password": re.compile(
        rf"(?i)(?<![a-z0-9])(?:{_LABEL}|credentials?|pass)(?![a-z0-9])[\s:=\-\u2013|,()]{{1,20}}(?=\S{{0,40}}\d)(?=\S{{0,40}}[A-Za-z!@#$%^&*])[^\s<>]{{6,}}"
        rf"|(?<![a-z0-9])(?:{_LABEL}|pass)(?![a-z0-9]){_SEPARATOR}(?=\S{{0,60}}[\d!@#$%^&*])[^\s<>]{{5,}}"
    ),
    "api_key": re.compile(r"(?i)\b(?:api key|secret key|client secret|access token|license key)\b" + _SEPARATOR + r"[A-Za-z0-9_\-+/=]{12,}"),
    "pin": re.compile(r"(?i)\b(?:pin|alarm code|door code|gate code)\b" + _SEPARATOR + r"\d{4,8}\b"),
    "url_credential": re.compile(r"(?i)://[^/\s:@\"'<>]+:[^/\s@\"'<>]+@|[?&](?:password|passwd|pwd|api_?key|access_token|client_secret)=[^&\s\"'<>]{4,}"),
}
_TITLE = re.compile(r"(?i)password|bitlocker|credential|recovery key|passcode|\bpins?\b|login")
_LABEL_KEY = re.compile(r"(?:^|_)(?:password|passwd|passphrase|passcode|pwd|psk|pin|(?:preshared|pre_shared|recovery|wifi|wi_fi|wpa2?|network)_key)$")
# Row columns this Solution writes itself: identifiers and hashes, never source text.
_OWN_COLUMNS = frozenset({
    "organization_id", "source_id", "folder_id", "parent_id", "ancestor_ids", "flexible_asset_type_id", "source_content_fingerprint",
    "presentation_fingerprint", "secret_fields", "secret_refs", "certificate",
})
# Taxonomy rows define fields and types; they hold no customer text.
_TAXONOMY = frozenset({"configuration_types", "configuration_statuses", "flexible_asset_types"})


def _plain(value: str) -> str:
    """Readable text of an HTML or plain value, with block ends kept as line breaks."""
    text = re.sub(r"(?i)</?(?:p|div|br|li|tr|h\d)\b[^>]*>", "\n", value)
    return re.sub(r"[\u00a0\u2007\u202f]", " ", re.sub(r"[\u200b-\u200d\u2060\ufeff\u00ad]", "", unescape(re.sub(r"<[^>]+>", " ", text))))


def _values(value: Any, key: str = "") -> Iterator[tuple[str, str]]:
    if isinstance(value, Mapping):
        for name, item in value.items():
            yield from _values(item, str(name))
    elif isinstance(value, (list, tuple)):
        for item in value:
            yield from _values(item, key)
    elif isinstance(value, str) or (isinstance(value, (int, float)) and not isinstance(value, bool)):
        yield key, str(value)


def scan_text(value: str) -> set[str]:
    """Signal names found in one text or HTML value."""
    text = _plain(value)
    found = {name for name, pattern in _SIGNALS.items() if pattern.search(text)}
    if any(match.group(1).strip(".,;()").casefold() not in _PLACEHOLDERS for match in _LABELLED.finditer(text)):
        found.add("password")
    if _SIGNALS["url_credential"].search(unescape(value)):  # links keep their address in an attribute
        found.add("url_credential")
    return found


def scan_row(resource_type: str, row: Mapping[str, Any]) -> list[str]:
    """Signal names for a projected row, sorted; empty means it may be saved."""
    if resource_type in _TAXONOMY:
        return []
    found: set[str] = set()
    for column, content in row.items():
        if column in _OWN_COLUMNS:
            continue
        for key, value in _values(content, str(column)):
            found |= scan_text(value)
            label = re.sub(r"[^a-z0-9]+", "_", key.casefold()).strip("_")
            if _LABEL_KEY.search(label) and len(value.strip()) >= 4 and value.split()[0].strip(".,;()").casefold() not in _PLACEHOLDERS:
                found.add("password")
    if resource_type == "documents" and _TITLE.search(str(row.get("name") or "")):
        found.add("title")
    return sorted(found)


def held_columns(signals: list[str]) -> dict[str, Any]:
    """Migration-item report of a held record: which signals, never what matched."""
    return {"held_text_signals": signals or None}
