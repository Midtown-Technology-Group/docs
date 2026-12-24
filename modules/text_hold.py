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
from html.parser import HTMLParser
from typing import Any

from modules import file_hold

HELD_DISPOSITION = "held_for_credential_review"

_LABEL = r"(?:passwords?|passwd|passphrase|passcode|pwd|pw|psk|pre-?shared[ _-]?key|wi-?fi[ _-]?key|wpa[23]?[ _-]?key|network[ _-]?key|recovery[ _-]?key)"
_SEPARATOR = r"\s*(?:is\b|[:=\-\u2013])\s*"
# A value after "password:" that says where the password is, not what it is.
_PLACEHOLDERS = frozenset({
    "see", "in", "n/a", "na", "none", "stored", "saved", "keeper", "itglue", "it", "glue", "vault", "tbd", "unknown", "blank", "[redacted]",
})
_LABELLED = re.compile(rf"(?i)(?<![a-z0-9])(?:{_LABEL}|pass)\s*[:=]\s*([^\s<>]{{4,}})")
_QUOTES = "\"'\u201c\u201d\u2018\u2019"
_NOT_A_LINK = r"(?!https?://|www\.|\\\\|[\w.+-]+@[\w-]+\.\w)"
_STATED = rf"(?i)(?<![a-z0-9])(?:{_LABEL}|pass)(?![a-z0-9])\s*(?:(?:is|was|to|as)\b\s*:?|[-\u2013=:])\s*"
# "the password is 'Welcome'": quotes mark a literal value, even the word "password".
_QUOTED = re.compile(rf"{_STATED}[{_QUOTES}]\s*([^{_QUOTES}\n]{{3,40}}?)\s*[{_QUOTES}]")
_QUOTED_BARE = re.compile(rf"(?i)(?<![a-z0-9])(?:{_LABEL}|pass)[ \t]+[{_QUOTES}](\S{{4,40}}?)[{_QUOTES}]")
_NOT_LITERAL = _PLACEHOLDERS | {"never", "never expires", "expired", "required", "changed", "optional", "not required"}
# "password is Welcome": a plain word stated as the value.
_PLAIN = re.compile(rf"{_STATED}([A-Za-z][A-Za-z_-]{{3,39}})(?=([.,;)]|[ \t]*(?:\n|$))?)")
# Words that follow "password is" or "password to" in ordinary prose.
_PROSE = frozenset("""
    about above accept access account accounts active actually again allow already also always another anything asked assigned automatically
    available based because been before being below blank both case changed change checked click complex computer configured
    confirm connect connected continue correct correctly created currently different disabled documented domain does done each email emailed
    enabled encrypted enter entered expired expires expire expiring first follow following forgotten found from gain generated given
    good have having here identical incorrect initially intentionally invalid kept known last later letters listed local located locked
    login long make manually maintained managed matching meet more must need needed never next none nothing noted normal obtained office
    once online only open optional option other password passwords permanent person possible prevent prompt prompted protected provide provided
    random recorded remember remote required reset reuse right same save saved secure sensitive sent server set shared should shown
    simple somewhere something standard still stored strong sure sync synced synchronized system temporary that their them then there
    these they this those time typed typically under unique unknown unlock unset updated update used user username using usually
    valid verify very weak what whatever when where which will windows with work working wrong your yours
""".split())
# "Password for the admin user: Abc123" and "What is the password? Abc123!".
_INDIRECT = re.compile(
    rf"(?i)(?<![a-z0-9])(?:{_LABEL}|pass)(?:(?:[ \t]+[\w'.()/-]{{1,20}}){{1,5}}[ \t]*[:=]|[ \t]*\?)\s*{_NOT_A_LINK}"
    r"(?=\S{0,40}[a-z])(?=\S{0,40}[\d!@#$%^&*])[^\s<>]{6,}"
)
# "Username / Password: jsmith / Abc123".
_PAIR = re.compile(rf"(?i)(?:user(?:[ _-]?name)?|login|e-?mail)\s*(?:/|&|and)\s*(?:{_LABEL}|pass)(?![a-z0-9])\W{{0,40}}[^\s/]+\s*/\s*([^\s<>]{{4,}})")
# A table heading that announces passwords: "Password", "Wi-Fi password", "Username / Password".
_HEADING = re.compile(rf"(?i)^\W*(?:[a-z0-9.\-]+[\s/&]+){{0,3}}(?:{_LABEL}|pass|pin|credentials?)(?:\s*(?:\([^)]*\)|/\s*[\w -]{{1,20}}|\d))?\W*$")
_OTHER_VALUE = re.compile(r"(?i)^(?:https?://.*|www\..*|\\\\.*|[\w.+-]+@[\w-]+(?:\.[\w-]+)+|[\d.:/()+-]+|.*[:?])$")
_SIGNALS: dict[str, re.Pattern[str]] = {
    # Eight groups; six or seven also counts, for a key cut short.
    "bitlocker_key": re.compile(r"(?<!\d)\d{6}(?:\s*[-\u2010-\u2015 ]\s*\d{6}){5,7}(?!\d)"),
    "private_key": re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY"),
    "password": re.compile(
        rf"(?i)(?<![a-z0-9])(?:{_LABEL}|credentials?|pass)(?![a-z0-9])[\s:=\-\u2013|,()]{{1,20}}(?=\S{{0,40}}\d)(?=\S{{0,40}}[A-Za-z!@#$%^&*])[^\s<>]{{6,}}"
        rf"|(?<![a-z0-9])(?:{_LABEL}|pass)(?![a-z0-9]){_SEPARATOR}(?=\S{{0,60}}[\d!@#$%^&*])[^\s<>]{{5,}}"
    ),
    "api_key": re.compile(r"(?i)\b(?:api key|secret key|client secret|access token)\b" + _SEPARATOR + r"[A-Za-z0-9_\-+/=]{12,}"),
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


class _Tables(HTMLParser):
    """Rows of cell text for every table, nested ones included."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.tables: list[list[list[str]]] = []
        self._open: list[list[list[str]]] = []

    def handle_starttag(self, tag: str, attrs: Any) -> None:
        if tag == "table":
            self._open.append([])
            self.tables.append(self._open[-1])
        elif tag == "tr" and self._open:
            self._open[-1].append([])
        elif tag in {"td", "th"} and self._open:
            if not self._open[-1]:
                self._open[-1].append([])
            self._open[-1][-1].append("")
        elif tag in {"p", "div", "br", "li"}:
            self.handle_data("\n")

    def handle_endtag(self, tag: str) -> None:
        if tag == "table" and self._open:
            self._open.pop()

    def handle_data(self, data: str) -> None:
        if self._open and self._open[-1] and self._open[-1][-1]:
            self._open[-1][-1][-1] += data


def _is_prose(word: str) -> bool:
    text = word.strip(f".,;:()[]*{_QUOTES}").casefold()
    return text in _PLACEHOLDERS or text in _PROSE


def _cell_holds_secret(cell: str, plain_words: bool) -> bool:
    """Whether a cell beside or below a password heading holds a value, not another label."""
    for line in cell.split("\n"):
        # "jsmith / Abc123" puts the password last.
        value = re.split(r"\s+/\s+", line.strip())[-1].strip()
        if not plain_words and not re.search(r"[\d!@#$%^&*]", value):
            continue
        if value and " " not in value and len(value) >= 4 and not _OTHER_VALUE.match(value) and not _is_prose(value) and not _HEADING.match(value):
            return True
    return False


def _table_password(value: str) -> bool:
    parser = _Tables()
    parser.feed(value)
    parser.close()
    for table in parser.tables:
        for index, row in enumerate(table):
            for column, cell in enumerate(row):
                heading = cell.strip()
                if not heading or len(heading) > 60 or not _HEADING.match(heading):
                    continue
                below = [other[column] for other in table[index + 1:] if len(other) == len(row)]
                # A plain word counts where the layout is clear: under a first-row
                # heading, or beside a label in a later or only row. Elsewhere it
                # is more likely to be the next heading or label.
                if any(_cell_holds_secret(item, index == 0) for item in below) or any(
                    _cell_holds_secret(item, index > 0 or not below) for item in row[column + 1:column + 2]
                ):
                    return True
    return False


def scan_text(value: str) -> set[str]:
    """Signal names found in one text or HTML value."""
    text = _plain(value)
    found = {name for name, pattern in _SIGNALS.items() if pattern.search(text)}
    if any(match.group(1).strip(".,;()").casefold() not in _PLACEHOLDERS for match in _LABELLED.finditer(text)):
        found.add("password")
    if "password" not in found and (
        _INDIRECT.search(text)
        or any(not _is_prose(match.group(1)) for match in _PAIR.finditer(text))
        or any(match.group(1).casefold() not in _NOT_LITERAL for match in _QUOTED.finditer(text))
        or any(not _is_prose(value) or value.casefold() == "password" for value in _QUOTED_BARE.findall(text))
        # A capital or a clause that ends there separates "is Welcome" from "is shared with".
        or any(not _is_prose(m.group(1)) and (m.group(2) is not None or m.group(1) != m.group(1).lower()) for m in _PLAIN.finditer(text))
        or ("<table" in value.lower() and _table_password(value))
    ):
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
    # A title points at a credential that may be in an image or attachment. While
    # those are never imported, the title and text checks above are enough.
    if resource_type == "documents" and not file_hold.itglue_files_held() and _TITLE.search(str(row.get("name") or "")):
        found.add("title")
    return sorted(found)


def held_columns(signals: list[str]) -> dict[str, Any]:
    """Migration-item report of a held record: which signals, never what matched."""
    return {"held_text_signals": signals or None}
