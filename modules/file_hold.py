"""Pre-ingestion hold for IT Glue files (Bifrost Vault ADR-0008).

IT Glue attachments and images can carry credentials outside any structured
field. Until a reviewed classification exists, every IT Glue file is held
before retrieval: no byte download, managed-file upload, preview, index
description or model submission, on any path (import, retry, child-only
sync, export recovery, inline index sync or scheduled description).

The hold never deletes. Existing attachment rows and stored objects stay
intact and are not pruned while the hold is on. Non-file content (records,
fields, document text and relationships) imports normally; inline image
sources in imported HTML are blanked unless they are the canonical managed
reference of an eligible stored file for that exact record (the caller's
allowed set), so a browser never fetches an IT Glue or embedded image on
preview and incoming HTML cannot smuggle in a reference. ``srcset`` values are
never kept. CSS that can load or embed an image (style blocks, risky ``style``
attributes, stylesheet links) and SVG, object and iframe content are dropped,
keeping the surrounding text. A source deletion that would remove stored files is held for
review, the parent preserved.

Image descriptions are a separate gate with the same rule: no image, native
editor uploads included, is read for or sent to a model and no cached
description is used while review is absent. Interactive uploads still work.

Releasing either gate is a reviewed code change to ``itglue_files_held`` or
``image_descriptions_held``, not a setting. Held files are reported as
metadata only: kind, numeric source ID, declared content type and size. No
file name, URL, opaque identifier or byte is retained.
"""

from __future__ import annotations

import re
from collections.abc import Mapping
from html import unescape
from typing import Any

HOLD_REASON = "itglue_file_hold"
HOLD_MESSAGE = "IT Glue files are held until a reviewed classification exists"
MAX_REPORTED_FILES = 50
MANAGED_PREFIX = "bifrost-attachment:"


def itglue_files_held() -> bool:
    """Whether IT Glue files are held. Releasing requires a reviewed change here."""
    return True


def image_descriptions_held() -> bool:
    """Whether image descriptions are off. Releasing requires a reviewed change here."""
    return True


class FileHoldActive(RuntimeError):
    """Raised by any IT Glue file path reached while the hold is on."""

    def __init__(self) -> None:
        super().__init__(HOLD_MESSAGE)


def require_released() -> None:
    if itglue_files_held():
        raise FileHoldActive()


def require_descriptions_released() -> None:
    if image_descriptions_held():
        raise FileHoldActive()


def _attribute(item: Mapping[str, Any], *names: str) -> Any:
    attrs = item.get("attributes")
    if not isinstance(attrs, Mapping):
        return None
    for name in names:
        for key in (name, name.replace("_", "-")):
            if attrs.get(key) not in (None, ""):
                return attrs[key]
    return None


def held_file_report(item: Mapping[str, Any], file_kind: str) -> dict[str, Any]:
    """Safe metadata for one held file: no name, URL, alias or content."""
    size = _attribute(item, "attachment_file_size", "size")
    try:
        declared_size = int(size) if size is not None and not isinstance(size, bool) else None
    except (TypeError, ValueError):
        declared_size = None
    content_type = _attribute(item, "attachment_content_type", "content_type")
    content_type = str(content_type)[:100] if isinstance(content_type, str) else None
    source_id = str(item.get("id") or "")
    if content_type is not None and not re.fullmatch(r"[A-Za-z0-9!#$&^_.+-]+/[A-Za-z0-9!#$&^_.+-]+", content_type):
        content_type = None
    return {
        "file_kind": file_kind,
        # Numeric IT Glue IDs only; composite or opaque identifiers are not retained.
        "source_id": source_id if re.fullmatch(r"\d{1,20}", source_id) else None,
        "content_type": content_type,
        "declared_size_bytes": declared_size,
        "source_missing": item.get("_source_missing") is True,
    }


_ATTRS = r"(?:[^>\"']|\"[^\"]*\"|'[^']*')*"
_TAG = re.compile(rf"<(?P<name>[A-Za-z][A-Za-z0-9:-]*)(?P<attrs>{_ATTRS})>")
_ATTR = re.compile(
    r"(?P<lead>\s+)(?P<name>[^\s=/>\"']+)(?:(?P<eq>\s*=\s*)(?P<value>\"[^\"]*\"|'[^']*'|[^\s\"'>]+))?"
)
_SOURCE_ATTRIBUTES = {"src", "data-src", "lowsrc", "dynsrc"}
_SOURCE_TAGS = {"img", "source", "input", "image"}
_SET_ATTRIBUTES = {"srcset", "data-srcset"}
# Legacy and media attributes that load an image from any element.
_LOADING_ATTRIBUTES = {"background", "poster"}
# Elements whose content can carry image bytes or loads (CSS, SVG, embedded documents):
# dropped with everything inside them.
_CONTAINER_ELEMENTS = ("style", "svg", "object", "iframe")
_CONTAINERS = [
    re.compile(rf"<{name}\b{_ATTRS}>(?:(?!<{name}\b)[\s\S])*?</{name}\s*>", re.IGNORECASE)
    for name in _CONTAINER_ELEMENTS
]
# An unclosed <style> makes the rest of the document CSS.
_OPEN_STYLE = re.compile(rf"<style\b{_ATTRS}>[\s\S]*\Z", re.IGNORECASE)
# Void or stray tags that load stylesheets or images, and leftovers of unclosed containers.
_LOADING_TAGS = re.compile(
    rf"</?(?:link|embed|image|feimage|use|svg|object|iframe|style)\b{_ATTRS}>", re.IGNORECASE
)
# Inline CSS that can load or embed anything: url(), image-set(), @import, legacy
# expression/behavior, or any escape or comment that could hide them.
_RISKY_CSS = ("url", "image", "import", "expression", "behavior", "binding", "src", "\\", "/*")


def _unquoted(raw: str) -> str:
    return raw[1:-1] if raw[:1] in {'"', "'"} and raw[-1:] == raw[:1] else raw


def _risky_style(raw: str) -> bool:
    css = unescape(_unquoted(raw)).lower()
    return any(marker in css for marker in _RISKY_CSS)


def hold_inline_images(html: str, allowed: frozenset[str] | set[str] = frozenset()) -> tuple[str, int]:
    """Keep inline image data and image loads out of imported HTML while files are held.

    Every image source is blanked except an exact reference in ``allowed``:
    canonical ``bifrost-attachment:<id>`` references the caller verified against
    eligible stored rows. ``srcset`` values are always blanked. CSS (style
    blocks, risky ``style`` attributes, stylesheet links) and SVG, object and
    iframe content are dropped; surrounding text is kept.
    """
    held = 0

    def drop(match: re.Match[str]) -> str:
        nonlocal held
        held += 1
        return ""

    for _ in range(64):  # innermost first, so nested containers unwrap fully
        before = html
        for container in _CONTAINERS:
            html = container.sub(drop, html)
        if html == before:
            break
    html = _OPEN_STYLE.sub(drop, html)
    html = _LOADING_TAGS.sub(drop, html)

    def tag(match: re.Match[str]) -> str:
        nonlocal held
        tag_name = match.group("name").lower()

        def attribute(attr: re.Match[str]) -> str:
            nonlocal held
            name = attr.group("name").lower()
            value = attr.group("value")
            if value is None:
                return attr.group(0)
            if name == "style":
                if not _risky_style(value):
                    return attr.group(0)
                held += 1
                return ""
            if name in _LOADING_ATTRIBUTES:
                held += 1
                return ""
            if name in _SET_ATTRIBUTES or (name in _SOURCE_ATTRIBUTES and tag_name in _SOURCE_TAGS):
                if value in {'""', "''"}:
                    return attr.group(0)
                if name in _SOURCE_ATTRIBUTES and _unquoted(value) in allowed:
                    return attr.group(0)
                held += 1
                return f'{attr.group("lead")}{attr.group("name")}{attr.group("eq")}""'
            return attr.group(0)

        attrs = _ATTR.sub(attribute, match.group("attrs"))
        return f"<{match.group('name')}{attrs}>"

    return _TAG.sub(tag, html), held


def hold_inline_images_in(value: Any, allowed: frozenset[str] | set[str] = frozenset()) -> tuple[Any, int]:
    """Apply ``hold_inline_images`` to every string inside a row value."""
    if isinstance(value, str):
        if "<" not in value:
            return value, 0
        return hold_inline_images(value, allowed)
    if isinstance(value, Mapping):
        total = 0
        result: dict[Any, Any] = {}
        for key, item in value.items():
            result[key], count = hold_inline_images_in(item, allowed)
            total += count
        return result, total
    if isinstance(value, list):
        total = 0
        items: list[Any] = []
        for item in value:
            held, count = hold_inline_images_in(item, allowed)
            items.append(held)
            total += count
        return items, total
    return value, 0
