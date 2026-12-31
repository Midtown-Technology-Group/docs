"""Shared, provider-managed branding for integration cards and dashboard tiles."""

from __future__ import annotations

import base64
import binascii
import re
from collections.abc import Iterable
from typing import Any

from bifrost import UserError, workflow

from modules.record_tables import tables
from modules import assets, docs_access

SOURCES_TABLE = "docs-integration-sources"
ASSETS_TABLE = assets.ASSETS_TABLE
TILES_TABLE = "docs-dash-tiles"
PAGE_SIZE = 250
MAX_BRANDING_KEYS = 100
MAX_NAME = 80
MAX_PNG_BYTES = 32_000
MAX_PNG_BASE64 = ((MAX_PNG_BYTES + 2) // 3) * 4
MAX_PNG_DIMENSION = 512
SOURCE_KEY = re.compile(r"^[a-z][a-z0-9_-]{0,63}$")
RESERVED_SOURCES = frozenset({"bifrost", "itglue", "native", "manual", "docs"})
BUILTIN_ICONS = frozenset({
    "Layers", "Server", "Network", "Router", "Cable", "Wifi", "Monitor", "Laptop", "Printer", "Smartphone",
    "HardDrive", "Database", "Cloud", "Globe", "Shield", "ShieldCheck", "Lock", "KeyRound", "Fingerprint", "Camera",
    "Building2", "MapPin", "Users", "User", "Headphones", "Phone", "Mail", "Calendar", "Clock", "FileText",
    "Folder", "BookOpen", "ClipboardList", "Tag", "CreditCard", "Package", "Box", "Archive", "Boxes", "LayoutGrid",
    "Code", "Terminal", "Settings", "Wrench", "Cpu", "Zap", "Activity", "Radio", "Video", "HeartPulse",
})


def _data(row: Any) -> dict[str, Any]:
    data = getattr(row, "data", row.get("data") if isinstance(row, dict) else None)
    return data if isinstance(data, dict) else {}


def _source_key(value: Any) -> str | None:
    key = str(value or "").strip().lower()
    return key if SOURCE_KEY.fullmatch(key) and key not in RESERVED_SOURCES else None


def _name(value: Any, source_key: str) -> str:
    text = " ".join(str(value or "").split())
    if not text:
        return source_key.replace("_", " ").replace("-", " ").title()
    if len(text) > MAX_NAME or not text.isprintable():
        raise UserError(f"Integration name must be printable and at most {MAX_NAME} characters")
    return text


def _png_icon(value: str) -> str | None:
    prefix = "data:image/png;base64,"
    if not value.startswith(prefix):
        return None
    encoded = value[len(prefix):]
    if not encoded or len(encoded) > MAX_PNG_BASE64:
        raise UserError("Integration icon must be a small PNG data URL")
    try:
        raw = base64.b64decode(encoded, validate=True)
    except (ValueError, binascii.Error):
        raise UserError("Integration icon must be a valid PNG data URL") from None
    if len(raw) > MAX_PNG_BYTES or raw[:8] != b"\x89PNG\r\n\x1a\n":
        raise UserError("Integration icon must be a small PNG data URL")
    offset = 8
    width = height = 0
    seen_ihdr = seen_idat = False
    while offset < len(raw):
        if offset + 12 > len(raw):
            raise UserError("Integration icon must be a valid PNG data URL")
        size = int.from_bytes(raw[offset:offset + 4], "big")
        end = offset + 12 + size
        if end > len(raw):
            raise UserError("Integration icon must be a valid PNG data URL")
        kind, payload, crc = raw[offset + 4:offset + 8], raw[offset + 8:offset + 8 + size], raw[offset + 8 + size:end]
        if int.from_bytes(crc, "big") != binascii.crc32(kind + payload) & 0xffffffff:
            raise UserError("Integration icon must be a valid PNG data URL")
        if not seen_ihdr:
            if kind != b"IHDR" or size != 13:
                raise UserError("Integration icon must be a valid PNG data URL")
            width, height = int.from_bytes(payload[:4], "big"), int.from_bytes(payload[4:8], "big")
            seen_ihdr = True
        elif kind == b"IDAT":
            seen_idat = True
        elif kind == b"IEND":
            if size or not seen_idat or end != len(raw):
                raise UserError("Integration icon must be a valid PNG data URL")
            break
        offset = end
    else:
        raise UserError("Integration icon must be a valid PNG data URL")
    if not width or not height or width > MAX_PNG_DIMENSION or height > MAX_PNG_DIMENSION:
        raise UserError(f"Integration PNG icons must be at most {MAX_PNG_DIMENSION} by {MAX_PNG_DIMENSION} pixels")
    return value


def _icon(value: Any) -> str:
    icon = str(value or "").strip()
    if not icon:
        return "Activity"
    if icon in BUILTIN_ICONS:
        return icon
    png = _png_icon(icon)
    if png is not None:
        return png
    raise UserError("Integration icon must be a built-in icon name or a small PNG data URL")


async def _pages(table: str):
    after_document_id = ""
    while True:
        page = await tables.query(table, after_document_id=after_document_id, limit=PAGE_SIZE, skip_count=True)
        batch = list(page.documents or [])
        if not batch:
            return
        yield batch
        if len(batch) < PAGE_SIZE:
            return
        after_document_id = str(getattr(batch[-1], "id", "") or "")
        if not after_document_id:
            return


def _asset_sources(data: dict[str, Any]) -> set[str]:
    cards = data.get("integration_cards")
    if isinstance(cards, dict):
        sources = {_source_key(key) for key, card in cards.items() if isinstance(card, dict)}
        sources.discard(None)
        if sources:
            return sources
    legacy = data.get("integration_card")
    source = _source_key(data.get("source_system")) if isinstance(legacy, dict) else None
    return {source} if source else set()


async def _discovered() -> dict[str, dict[str, int]]:
    counts: dict[str, dict[str, int]] = {}
    allowed_types, allowed_orgs = await docs_access.staff_scope()
    def visible(data: dict[str, Any], type_key: str, asset_type_id: str | None = None) -> bool:
        organization_id = str(data.get("organization_id") or "")
        return bool(organization_id and (allowed_orgs is None or organization_id in allowed_orgs)
                    and docs_access.type_allowed(allowed_types, type_key, asset_type_id))
    async for batch in _pages(ASSETS_TABLE):
        for row in batch:
            data = _data(row)
            type_id = str(data.get("flexible_asset_type_id") or "")
            kind = "configurations" if type_id == assets.CONFIGURATION_TYPE_ID else "flexible-assets"
            if visible(data, kind, type_id or None):
                for source in _asset_sources(data):
                    counts.setdefault(source, {"asset_count": 0, "tile_count": 0})["asset_count"] += 1
    async for batch in _pages(TILES_TABLE):
        for row in batch:
            data = _data(row)
            source = _source_key(str(data.get("source_key") or "").split(".", 1)[0])
            if source and visible(data, str(data.get("type_key") or "")):
                counts.setdefault(source, {"asset_count": 0, "tile_count": 0})["tile_count"] += 1
    return counts


async def _overrides(keys: Iterable[str] | None = None) -> dict[str, dict[str, Any]]:
    if keys is not None:
        wanted = list(keys)
        if not wanted:
            return {}
        page = await tables.query(SOURCES_TABLE, document_ids=wanted, limit=len(wanted), skip_count=True)
        result: dict[str, dict[str, Any]] = {}
        for row in page.documents or []:
            key = _source_key(_data(row).get("source_key") or getattr(row, "id", ""))
            if key in wanted:
                result[key] = _data(row)
        return result
    result = {}
    async for batch in _pages(SOURCES_TABLE):
        for row in batch:
            data = _data(row)
            key = _source_key(data.get("source_key") or getattr(row, "id", ""))
            if key:
                result[key] = data
    return result


def _branding(source: str, override: dict[str, Any] | None = None) -> dict[str, str]:
    override = override or {}
    return {"name": _name(override.get("name"), source), "icon": _icon(override.get("icon"))}


async def _admin_sources() -> list[dict[str, Any]]:
    counts = await _discovered()
    overrides = await _overrides()
    return [{"source_key": source, **_branding(source, overrides.get(source)), **counts[source]}
            for source in sorted(counts)]


@workflow(name="docs_integration_sources_admin_list", description="Discover visible integration card and dashboard sources with provider-managed branding.", category="Bifrost Docs")
async def docs_integration_sources_admin_list() -> dict[str, Any]:
    await docs_access.require_provider_admin("Viewing integration source settings")
    return {"sources": await _admin_sources()}


@workflow(name="docs_integration_sources_save", description="Save provider-managed display branding for a discovered integration source.", category="Bifrost Docs")
async def docs_integration_sources_save(source_key: str, name: str = "", icon: str = "") -> dict[str, Any]:
    await docs_access.require_provider_admin("Changing integration source settings")
    source = _source_key(source_key)
    if not source:
        raise UserError("Choose a non-reserved integration source")
    discovered = await _discovered()
    if source not in discovered:
        raise UserError("That integration source is not available")
    branding = {"source_key": source, "name": _name(name, source), "icon": _icon(icon)}
    await tables.upsert(SOURCES_TABLE, source, branding)
    return {**branding, **discovered[source]}


@workflow(name="docs_integration_source_branding", description="Return branding only for explicitly requested integration source keys.", category="Bifrost Docs")
async def docs_integration_source_branding(source_keys: list[str]) -> dict[str, Any]:
    await docs_access.require_docs_user("Reading integration branding")
    if not isinstance(source_keys, list) or len(source_keys) > MAX_BRANDING_KEYS:
        raise UserError(f"Provide at most {MAX_BRANDING_KEYS} integration source keys")
    keys = sorted({_source_key(value) for value in source_keys} - {None})
    overrides = await _overrides(keys)
    return {"sources": {key: _branding(key, overrides[key]) for key in keys if key in overrides}}
