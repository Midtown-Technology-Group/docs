"""Opaque Bifrost Vault credential bindings for imported Docs records (Vault ADR-0008, contract v1).

Docs never holds, resolves or reveals a credential. It records only that an
independently verified Vault binding is associated with one imported record:
``{organization_id, asset_kind, asset_id, purpose, binding_id}``. Vault keeps
source password IDs, native locators and every value in its own ledger.

The rows live in restricted operational tables that no export, search, index,
revision or agent tool reads. A withdrawn binding is a permanent tombstone:
Docs IDs are deterministic, so a deleted and re-imported (or unmapped and
remapped) record comes back with the same ``asset_id`` and must not silently
regain an old association.
"""

from __future__ import annotations

import hashlib
import json
import uuid
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any, Mapping


from modules.record_tables import tables
from modules.assets import ASSETS_TABLE, CONFIGURATION_TYPE_ID
from modules.migration_core import stable_id

BINDINGS_TABLE = "docs-credential-bindings"
BATCHES_TABLE = "docs-credential-binding-batches"
SOURCE_MAP_TABLE = "docs-source-map"

CROSSWALK_VERSION = 1
BATCH_VERSION = 1
PURPOSES = frozenset({"itglue_password"})
ORGANIZATION_KIND = "organization"
UNPARENTED = "unparented"

# Docs resource kind -> table holding the live imported record.
ASSET_TABLES: dict[str, str] = {
    "configurations": ASSETS_TABLE,
    "flexible_assets": ASSETS_TABLE,
    "documents": "docs-documents",
    "locations": "docs-locations",
    "domains": "docs-domains",
    "ssl_certificates": "docs-ssl-certificates",
}
ASSET_KINDS = frozenset(ASSET_TABLES)

PENDING = "pending"
ACTIVE = "active"
WITHDRAWN = "withdrawn"
BATCH_APPLYING = "applying"
BATCH_APPLIED = "applied"
BATCH_STATUSES = frozenset({BATCH_APPLYING, BATCH_APPLIED})

MAX_BATCH_BYTES = 1_000_000
MAX_BINDINGS = 1000

_BATCH_KEYS = frozenset({"batch_version", "batch_id", "bindings"})
_BINDING_KEYS = frozenset({"organization_id", "asset_kind", "asset_id", "purpose", "binding_id"})
CROSSWALK_FIELDS = (
    "crosswalk_version", "source_system", "source_organization_id", "parent_kind",
    "parent_source_id", "organization_id", "asset_kind", "asset_id", "imported_at",
)


class BindingError(ValueError):
    """A batch or binding that must be rejected before any change is applied."""


def _reject_duplicate_keys(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for key, value in pairs:
        if key in result:
            # Never echo untrusted key names.
            raise BindingError("Duplicate key in credential binding batch")
        result[key] = value
    return result


def _canonical_uuid(value: Any, field: str, *, version: int | None = None) -> str:
    if not isinstance(value, str):
        raise BindingError(f"{field} must be a UUID string")
    try:
        parsed = uuid.UUID(value)
    except ValueError:
        raise BindingError(f"{field} must be a UUID string") from None
    if str(parsed) != value:
        raise BindingError(f"{field} must be a canonical lowercase UUID")
    if version is not None and parsed.version != version:
        raise BindingError(f"{field} must be a random UUIDv{version}")
    return value


@dataclass(frozen=True)
class Binding:
    organization_id: str
    asset_kind: str
    asset_id: str
    purpose: str
    binding_id: str

    def as_dict(self) -> dict[str, str]:
        return {
            "organization_id": self.organization_id,
            "asset_kind": self.asset_kind,
            "asset_id": self.asset_id,
            "purpose": self.purpose,
            "binding_id": self.binding_id,
        }


@dataclass(frozen=True)
class Batch:
    batch_id: str
    organization_id: str
    bindings: tuple[Binding, ...]
    digest: str


def parse_batch(text: Any) -> Batch:
    """Parse the exact batch string Vault issued. Any deviation rejects the whole batch."""
    if not isinstance(text, str):
        raise BindingError("The credential binding batch must be passed as its exact JSON text")
    if len(text.encode("utf-8")) > MAX_BATCH_BYTES:
        raise BindingError("The credential binding batch is too large")
    try:
        document = json.loads(text, object_pairs_hook=_reject_duplicate_keys)
    except BindingError:
        raise
    except ValueError:
        raise BindingError("The credential binding batch is not valid JSON") from None
    if not isinstance(document, dict) or set(document) != _BATCH_KEYS:
        raise BindingError("The credential binding batch has missing or unknown fields")
    version = document["batch_version"]
    if type(version) is not int or version != BATCH_VERSION:
        raise BindingError("Unsupported credential binding batch version")
    batch_id = _canonical_uuid(document["batch_id"], "batch_id", version=4)
    raw_bindings = document["bindings"]
    if not isinstance(raw_bindings, list) or not raw_bindings:
        raise BindingError("The credential binding batch has no bindings")
    if len(raw_bindings) > MAX_BINDINGS:
        raise BindingError("The credential binding batch has too many bindings")

    bindings: list[Binding] = []
    seen: set[str] = set()
    for raw in raw_bindings:
        if not isinstance(raw, dict) or set(raw) != _BINDING_KEYS:
            raise BindingError("A credential binding has missing or unknown fields")
        for key in _BINDING_KEYS:
            if not isinstance(raw[key], str):
                raise BindingError(f"{key} must be a string")
        organization_id = _canonical_uuid(raw["organization_id"], "organization_id")
        asset_kind = raw["asset_kind"]
        if asset_kind not in ASSET_KINDS and asset_kind != ORGANIZATION_KIND:
            raise BindingError("A credential binding names an unsupported asset kind")
        asset_id = _canonical_uuid(raw["asset_id"], "asset_id")
        if asset_kind == ORGANIZATION_KIND and asset_id != organization_id:
            raise BindingError("An organization binding must name its own organization")
        purpose = raw["purpose"]
        if purpose not in PURPOSES:
            raise BindingError("A credential binding names an unsupported purpose")
        binding_id = _canonical_uuid(raw["binding_id"], "binding_id", version=4)
        if binding_id in seen:
            raise BindingError("A binding ID appears more than once in the batch")
        seen.add(binding_id)
        bindings.append(Binding(organization_id, asset_kind, asset_id, purpose, binding_id))

    organizations = {binding.organization_id for binding in bindings}
    if len(organizations) != 1:
        raise BindingError("A credential binding batch covers exactly one organization")
    return Batch(
        batch_id=batch_id,
        organization_id=organizations.pop(),
        bindings=tuple(bindings),
        # The exact bytes Vault issued, whitespace and key order included.
        digest=batch_digest(text),
    )


def batch_digest(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


@dataclass(frozen=True)
class Provenance:
    """Evidence, verified outside writable Docs data, that Vault issued this exact batch.

    ``crosswalk`` pins each parented ``asset_id`` to the source-map
    ``migrated_at`` (last source-driven write) Vault verified, and each
    confirmed unparented organization to ``UNPARENTED``. ``mapping_id`` and
    ``mapping_updated_at`` pin the IT Glue integration mapping revision Vault
    approved. A digest alone authenticates nothing: the qualified handoff must
    bind issuer, approved pair, batch bytes, this complete snapshot, mapping
    continuity and the window.
    """

    batch_digest: str
    organization_id: str
    source_organization_id: str
    mapping_id: str
    mapping_updated_at: str
    issued_at: datetime
    expires_at: datetime
    crosswalk: Mapping[str, str]


def verify_provenance(batch_text: str, batch: Batch, provenance: Any) -> Provenance:
    """Authenticate the Vault handoff for one batch.

    The approval and provenance mechanism is not qualified yet (ADR-0008,
    "Before live use"). Until it is, every attach fails closed here. Tests
    substitute a synthetic verifier.
    """
    raise BindingError("Credential binding provenance is not qualified; attaching bindings is disabled")


def verify_display_continuity(binding_row: Mapping[str, Any], current: Mapping[str, Any]) -> bool:
    """Independent evidence that the verified snapshot and mapping still hold for display.

    Not qualified yet: every placeholder stays suppressed. Tests substitute a
    synthetic verifier. Writable Docs data (bindings, batches, source map,
    targets) can corroborate but never establish this on its own.
    """
    return False


def expected_asset_id(organization_id: str, asset_kind: str, parent_source_id: str) -> str:
    return stable_id(organization_id, asset_kind, parent_source_id)


def is_live_target(
    row_data: Mapping[str, Any] | None, organization_id: str, asset_kind: str, parent_source_id: str
) -> bool:
    """A live, unarchived, IT Glue-owned record of exactly this kind and source in this organization."""
    if not isinstance(row_data, Mapping) or row_data.get("organization_id") != organization_id:
        return False
    if row_data.get("archived") is not False and row_data.get("archived") is not None:
        return False
    if row_data.get("source_system") != "itglue" or str(row_data.get("source_id") or "") != parent_source_id:
        return False
    if not parent_source_id:
        return False
    if asset_kind == "configurations":
        return row_data.get("flexible_asset_type_id") == CONFIGURATION_TYPE_ID
    if asset_kind == "flexible_assets":
        # Configurations and flexible assets share one table; the type decides the kind.
        type_id = row_data.get("flexible_asset_type_id")
        return isinstance(type_id, str) and bool(type_id) and type_id != CONFIGURATION_TYPE_ID
    return True


def crosswalk_row(map_data: Mapping[str, Any]) -> dict[str, Any]:
    """The operator-only projection of one live source-map row (no fingerprints or content)."""
    return {
        "crosswalk_version": CROSSWALK_VERSION,
        "source_system": "itglue",
        "source_organization_id": str(map_data.get("source_organization_id") or ""),
        "parent_kind": str(map_data.get("resource_type") or ""),
        "parent_source_id": str(map_data.get("source_id") or ""),
        "organization_id": str(map_data.get("organization_id") or ""),
        "asset_kind": str(map_data.get("resource_type") or ""),
        "asset_id": str(map_data.get("destination_id") or ""),
        "imported_at": str(map_data.get("migrated_at") or ""),
    }


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


async def withdraw_asset_bindings(organization_id: str, asset_kind: str, asset_id: str, reason: str) -> int:
    """Tombstone every pending or active binding on one record. Rows are never deleted."""
    withdrawn = 0
    while True:
        rows = []
        for state in (PENDING, ACTIVE):
            page = await tables.query(
                BINDINGS_TABLE,
                where={"organization_id": organization_id, "asset_kind": asset_kind, "asset_id": asset_id, "state": state},
                limit=100,
            )
            rows.extend(page.documents or [])
        if not rows:
            return withdrawn
        for row in rows:
            await tables.update(BINDINGS_TABLE, str(row.id), {
                "state": WITHDRAWN, "withdrawn_at": _now(), "withdrawn_reason": reason,
            })
            withdrawn += 1
