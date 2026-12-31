"""The table client every Docs module uses. It accepts only plain record IDs.

The SDK places a record ID in the request path as given, so an ID holding a path
separator or an escape would name something other than one record. Reads treat such an ID
as a record that does not exist; writes refuse it.
"""

from __future__ import annotations

import re
from typing import Any

from bifrost import UserError
from bifrost import tables as sdk_tables

_UNSAFE = re.compile(r"[/\\?#%\x00-\x1f\x7f]")


def is_plain_id(value: Any) -> bool:
    """Whether the SDK can address exactly one record with this ID."""
    text = str(value)
    return value is not None and text.strip() not in {"", ".", ".."} and not _UNSAFE.search(text)


def _require(value: Any) -> None:
    if not is_plain_id(value):
        raise UserError("That record ID is not valid")


class tables(sdk_tables):  # noqa: N801 - stands in for the SDK's own lowercase name
    @staticmethod
    async def get(table: str, doc_id: str, *args: Any, **kwargs: Any) -> Any:
        return await sdk_tables.get(table, doc_id, *args, **kwargs) if is_plain_id(doc_id) else None

    @staticmethod
    async def update(table: str, doc_id: str, *args: Any, **kwargs: Any) -> Any:
        _require(doc_id)
        return await sdk_tables.update(table, doc_id, *args, **kwargs)

    @staticmethod
    async def delete_document(table: str, doc_id: str, *args: Any, **kwargs: Any) -> Any:
        _require(doc_id)
        return await sdk_tables.delete_document(table, doc_id, *args, **kwargs)

    @staticmethod
    async def insert(table: str, data: dict[str, Any], id: str | None = None, *args: Any, **kwargs: Any) -> Any:
        if id is not None:
            _require(id)
        return await sdk_tables.insert(table, data, id, *args, **kwargs)

    @staticmethod
    async def upsert(table: str, id: str, *args: Any, **kwargs: Any) -> Any:
        _require(id)
        return await sdk_tables.upsert(table, id, *args, **kwargs)
