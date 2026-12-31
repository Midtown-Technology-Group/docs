"""Resolve newly authored references using the original caller's grants."""
from html.parser import HTMLParser
import re

from bifrost import UserError
from modules.record_tables import tables
from modules import assets, docs_access

TARGETS = {
    "documents": "docs-documents", "locations": "docs-locations",
    "domains": "docs-domains", "ssl-certificates": "docs-ssl-certificates",
    "passwords": "docs-passwords", "flexible-assets": assets.ASSETS_TABLE,
}


async def validate_reference(org: str, value: str, target: str | None = None) -> None:
    unavailable = UserError("Choose an available record of the configured type in this organization.")
    if not isinstance(value, str):
        raise unavailable
    kind, _, record_id = value.partition(":")
    if kind not in TARGETS or not re.fullmatch(r"[a-zA-Z0-9_-]{1,128}", record_id):
        raise unavailable
    expected, _, subtype = (target or kind).partition(":")
    if kind != expected or (subtype and kind != "flexible-assets"):
        raise unavailable
    row = await tables.get(TARGETS[kind], record_id, scope=org)
    data = getattr(row, "data", None) or {}
    if data.get("organization_id") != org or data.get("archived") or data.get("is_enabled") is False:
        raise unavailable
    if subtype and data.get("flexible_asset_type_id") != subtype:
        raise unavailable
    try:
        await docs_access.require_type(org, kind, data.get("flexible_asset_type_id"))
        # Legacy locations have no restriction column. Their table policy is type-scoped.
        if kind != "locations" or "restricted" in data:
            await docs_access.require_unrestricted_or_admin(data)
    except UserError:
        raise unavailable from None


class _References(HTMLParser):
    def __init__(self):
        super().__init__()
        self.values: set[str] = set()

    def handle_starttag(self, tag, attrs):
        if tag == "span":
            for key, value in attrs:
                if key == "data-docs-record":
                    self.values.add(value or "")


def references(content: str) -> set[str]:
    parser = _References()
    if "data-docs-record" in content.lower():
        parser.feed(content)
        parser.close()
    return parser.values


async def validate_document_references(org: str, content: str, previous: str = "", document_id: str = "") -> None:
    current = references(content)
    if len(current) > 100:
        raise UserError("A document can reference up to 100 distinct records.")
    for value in current - references(previous):
        if value == f"documents:{document_id}":
            raise UserError("Choose a different document.")
        await validate_reference(org, value)
