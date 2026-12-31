"""Shared asset storage and the legacy configuration import adapter."""
from __future__ import annotations

from collections.abc import Mapping

from bifrost import UserError

from modules.record_tables import tables

ASSETS_TABLE = "docs-assets"
CONFIGURATION_TYPE_ID = "07c81ea7-d387-5ea2-a7e8-11e74fe59ad9"
KINDS = {"configurations", "flexible-assets"}
VERSION = "assets-v1"
UPGRADES_TABLE = "docs-upgrades"
UPGRADE_ID = "eb98c6a0-ab7e-42a0-ab7c-d6a276a7d967"


CONFIGURATION_FIELDS = (
    "configuration_type_name", "configuration_status_name", "hostname", "primary_ip", "ip_address",
    "mac_address", "manufacturer_name", "model_name", "serial_number", "asset_tag", "purchased_at",
    "installed_at", "warranty_expires_at", "notes", "interfaces",
)


def file_segment(type_id: str) -> str:
    """Keep existing managed files and their grant prefixes valid."""
    return "configurations" if type_id == CONFIGURATION_TYPE_ID else "flexible_assets"


def asset_where(kind: str) -> dict:
    return {"flexible_asset_type_id": CONFIGURATION_TYPE_ID} if kind == "configurations" else {}


def matches_kind(kind: str, data: Mapping) -> bool:
    return kind != "configurations" or data.get("flexible_asset_type_id") == CONFIGURATION_TYPE_ID


def asset_fields(kind: str, data: dict) -> dict:
    """Translate a legacy API/source payload once, at the boundary."""
    if kind != "configurations":
        return data
    row = dict(data)
    if row.get("flexible_asset_type_id", CONFIGURATION_TYPE_ID) != CONFIGURATION_TYPE_ID:
        raise UserError("Conflicting asset type on configuration.")
    if "traits" in row and not isinstance(row["traits"], dict):
        raise UserError("Invalid configuration traits.")
    traits = dict(row.get("traits", {}))
    for key in CONFIGURATION_FIELDS:
        if key in row:
            if key in traits and traits[key] != row[key]:
                raise UserError(f"Conflicting configuration field {key}.")
            traits[key] = row.pop(key)
    row.update(flexible_asset_type_id=CONFIGURATION_TYPE_ID, traits=traits)
    row.setdefault("restricted", False)
    return row


async def is_ready() -> bool:
    status = await tables.get(UPGRADES_TABLE, UPGRADE_ID)
    return bool(status and status.data.get("state") == "complete" and status.data.get("upgrade") == VERSION)


async def require_ready() -> None:
    if not await is_ready():
        raise UserError("A provider administrator must finish the Bifrost Docs asset upgrade first.")
