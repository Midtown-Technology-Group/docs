"""Validation and redaction for authored flexible-asset traits.

The flexible-assets table deliberately stores imported traits as JSON.  This
module is the narrow write boundary for authored assets: it follows the field
normalization used by the manual editor, keeps values the editor cannot change,
and refuses a caller-supplied value that is not part of the editable schema.
"""

from __future__ import annotations

import math
import re
from collections.abc import Mapping
from typing import Any

from bifrost import UserError

from modules.record_tables import tables
from modules import docs_access
from modules.record_references import references, validate_document_references, validate_reference

TYPES_TABLE = "docs-flexible-asset-types"

_SAFE_TYPES = frozenset({"text", "textbox", "richtext", "number", "date", "checkbox", "select", "header", "url", "tag", "upload", "relationship"})
_PROTECTED_TYPES = frozenset({"password", "totp"})
_EDITABLE_TYPES = _SAFE_TYPES - {"header", "upload"}
_TYPE_ALIASES = {
    "textarea": "textbox", "multiline": "textbox", "boolean": "checkbox", "bool": "checkbox",
    "dropdown": "select", "choice": "select", "percent": "number", "link": "url", "website": "url",
    "tags": "tag", "file": "upload", "attachment": "upload", "secret": "password", "credential": "password",
}


def _data(row: Any) -> dict[str, Any]:
    data = getattr(row, "data", None)
    return dict(data) if isinstance(data, dict) else {}


def _definition(raw: Any) -> dict[str, Any] | None:
    if not isinstance(raw, Mapping):
        return None
    attributes = raw.get("attributes")
    return dict(attributes) if isinstance(attributes, Mapping) else dict(raw)


def _key(definition: Mapping[str, Any]) -> str:
    value = definition.get("key", definition.get("name-key", definition.get("name_key")))
    return value.strip() if isinstance(value, str) else ""


def _kind(definition: Mapping[str, Any]) -> str:
    value = definition.get("type") if isinstance(definition.get("type"), str) else definition.get("kind") if isinstance(definition.get("kind"), str) else ""
    normalized = re.sub(r"[ _-]+", "_", value.lower().strip())
    return _TYPE_ALIASES.get(normalized, normalized)


def _name(definition: Mapping[str, Any], key: str) -> str:
    value = definition.get("name")
    return value.strip() if isinstance(value, str) and value.strip() else key


def _options(definition: Mapping[str, Any]) -> set[str]:
    raw = definition.get("options")
    if not isinstance(raw, list):
        return set()
    values: set[str] = set()
    for option in raw:
        if isinstance(option, str) and option:
            values.add(option)
        elif isinstance(option, Mapping):
            value = option.get("value") if isinstance(option.get("value"), str) else option.get("name")
            if isinstance(value, str) and value:
                values.add(value)
    return values


def _schema(raw_fields: Any) -> tuple[dict[str, dict[str, Any]], set[str], set[str]]:
    """Return safe fields, protected keys, and opaque unsupported keys.

    A duplicate safe key follows ``safeAssetFields`` and uses the first usable
    definition.  Protected definitions always win, so a malformed duplicate
    cannot make a password trait writable.
    """
    fields: dict[str, dict[str, Any]] = {}
    protected: set[str] = set()
    opaque: set[str] = set()
    if not isinstance(raw_fields, list):
        return fields, protected, opaque
    for index, raw in enumerate(raw_fields):
        definition = _definition(raw)
        if definition is None:
            continue
        kind = _kind(definition)
        key = _key(definition)
        if kind in _PROTECTED_TYPES:
            if key:
                protected.add(key)
            continue
        if kind not in _SAFE_TYPES:
            if key:
                opaque.add(key)
            continue
        key = key or (f"header_{index + 1}" if kind == "header" else "")
        if not key or key in fields:
            continue
        fields[key] = {
            "key": key,
            "name": _name(definition, key),
            "kind": kind,
            "required": definition.get("required") is True,
            "options": _options(definition),
        }
    return fields, protected, opaque


def _empty(value: Any) -> bool:
    return value is None or value == ""


def _scalar(value: Any) -> bool:
    return value is None or isinstance(value, (str, int, float, bool)) and not isinstance(value, complex)


def _validate_value(field: Mapping[str, Any], value: Any) -> None:
    name, kind = str(field["name"]), str(field["kind"])
    if not _scalar(value):
        raise UserError(f"{name} must be a scalar value")
    if _empty(value):
        return
    if kind == "richtext" and not isinstance(value, str):
        raise UserError(f"{name} must be text")
    if kind == "checkbox" and not isinstance(value, bool):
        raise UserError(f"{name} must be a checkbox value")
    if kind == "number":
        if isinstance(value, bool):
            raise UserError(f"{name} must be a number")
        try:
            if not math.isfinite(float(value)):
                raise ValueError
        except (TypeError, ValueError):
            raise UserError(f"{name} must be a number") from None
    if kind == "select":
        if not isinstance(value, str):
            raise UserError(f"{name} must be one of the configured options")
        options = field["options"]
        if options and value not in options:
            raise UserError(f"{name} must be one of the configured options")


async def _type(organization_id: str, type_id: str) -> dict[str, Any]:
    row = await tables.get(TYPES_TABLE, type_id)
    if row is None:
        raise UserError("Asset type not found")
    await docs_access.require_type(organization_id, "flexible-assets", type_id)
    return _data(row)


async def compatible_traits(existing: dict, target_type: str) -> dict:
    """Carry only values that are editable and valid in both type definitions."""
    source_keys = await public_trait_keys(existing["flexible_asset_type_id"])
    target = await tables.get(TYPES_TABLE, target_type)
    fields, protected, _ = _schema(_data(target).get("fields"))
    carried = {}
    for key, value in (existing.get("traits") or {}).items():
        field = fields.get(key)
        if key not in source_keys or key in protected or not field or field["kind"] not in _EDITABLE_TYPES:
            continue
        try:
            _validate_value(field, value)
        except UserError:
            continue
        carried[key] = value
    return carried


async def validate_asset(organization_id: str, existing: dict, changes: dict, *, restore: bool = False, validated_interfaces: bool = False) -> dict:
    """Validate an authored asset write and return changes with merged traits.

    ``existing`` is empty when creating a record.  Edits retain their type and
    every omitted trait; source fields the UI cannot edit may be echoed back
    unchanged, but may never be introduced or altered by a caller.
    """
    if not isinstance(existing, dict) or not isinstance(changes, dict):
        raise UserError("Asset changes must be objects")
    organization_id = str(organization_id or "").strip()
    if not organization_id:
        raise UserError("organization_id is required")
    creating = not existing
    existing_type = str(existing.get("flexible_asset_type_id") or "").strip()
    supplied_type = changes.get("flexible_asset_type_id")
    if creating:
        type_id = str(supplied_type or "").strip()
        if not type_id:
            raise UserError("Asset type is required")
    else:
        if not existing_type:
            raise UserError("Asset type is required")
        type_id = existing_type
        if "flexible_asset_type_id" in changes and str(supplied_type or "").strip() != type_id:
            raise UserError("Asset type cannot be changed")

    type_data = await _type(organization_id, type_id)
    if creating and type_data.get("active") is False:
        raise UserError("Asset type is not active")
    fields, protected, opaque = _schema(type_data.get("fields"))

    previous = existing.get("traits")
    previous_traits = dict(previous) if isinstance(previous, Mapping) else {}
    if "traits" in changes and not isinstance(changes["traits"], Mapping):
        raise UserError("Asset fields must be an object")
    incoming = changes.get("traits") if isinstance(changes.get("traits"), Mapping) else {}
    merged = dict(previous_traits)
    if restore and "traits" in changes:
        # Replace only editable values. Legacy fields, attachments and secrets stay in place.
        for key, field in fields.items():
            if key not in protected and field["kind"] in _EDITABLE_TYPES:
                merged.pop(key, None)
        incoming = {key: value for key, value in incoming.items()
                    if key in fields and key not in protected and fields[key]["kind"] in _EDITABLE_TYPES}
    for raw_key, value in incoming.items():
        key = str(raw_key)
        if key in protected:
            raise UserError(f"{key} is a protected asset field")
        # The manual UI includes opaque source traits unchanged in its complete
        # form payload.  Accept that no-op while preventing a write to it.
        if key in merged and value == merged[key]:
            continue
        field = fields.get(key)
        if field is None:
            if key in opaque:
                raise UserError(f"{key} is not editable")
            raise UserError(f"{key} is not defined by this asset type")
        if field["kind"] not in _EDITABLE_TYPES:
            raise UserError(f"{field['name']} is not editable")
        # The old integration API has already validated interface objects.
        # Revision values also originate in stored records, not editable input.
        if not (field["kind"] == "textbox" and isinstance(value, list)
                and (restore or (validated_interfaces and key == "interfaces"))):
            _validate_value(field, value)
        if field["kind"] in {"textbox", "richtext"} and isinstance(value, str):
            if field["required"] and not re.sub(r"</?[a-zA-Z][^>]*>|&nbsp;", "", value).strip() and not references(value):
                raise UserError(f"{field['name']} is required")
            await validate_document_references(organization_id, value, str(merged.get(key) or ""))
        if field["kind"] == "relationship" and not _empty(value):
            if len(field["options"]) != 1:
                raise UserError("Select a relationship target type")
            await validate_reference(organization_id, value, next(iter(field["options"])))
        merged[key] = value

    for field in fields.values():
        if field["kind"] in _EDITABLE_TYPES and field["required"] and _empty(merged.get(field["key"])):
            raise UserError(f"{field['name']} is required")

    cleaned = dict(changes)
    if not creating:
        cleaned.pop("flexible_asset_type_id", None)
    cleaned["traits"] = merged
    return cleaned


async def public_trait_keys(type_id: str) -> set[str]:
    """Return only public, schema-declared trait values for history responses."""
    normalized_type_id = str(type_id or "").strip()
    if not normalized_type_id:
        return set()
    row = await tables.get(TYPES_TABLE, normalized_type_id)
    if row is None:
        return set()
    fields, protected, _ = _schema(_data(row).get("fields"))
    return {key for key, field in fields.items() if key not in protected and field["kind"] != "header"}


async def public_traits(type_id: str, traits: dict) -> dict:
    keys = await public_trait_keys(type_id)
    return {k: v for k, v in traits.items() if k in keys} if isinstance(traits, Mapping) else {}
