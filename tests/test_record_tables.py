"""Every module reaches records through a table client that accepts only plain IDs."""

import ast
import asyncio
from pathlib import Path

import pytest
from bifrost import UserError

from modules import record_tables
from modules.record_tables import is_plain_id, tables

ROOT = Path(__file__).resolve().parents[1]
UNSAFE = ["../../docs-staff/documents/x", "..", ".", " .. ", "a/b", "a\\b", "a%2fb", "a?x=1", "a#b", "a\nb", "", None]


@pytest.fixture
def calls(monkeypatch):
    made = []

    def record(name):
        async def call(*args, **kwargs):
            made.append((name, args, kwargs))
            return name
        return staticmethod(call)

    for name in ("get", "update", "delete_document", "insert", "upsert"):
        monkeypatch.setattr(record_tables.sdk_tables, name, record(name))
    return made


@pytest.mark.parametrize("value", UNSAFE)
def test_unsafe_ids_never_reach_the_sdk(calls, value) -> None:
    assert asyncio.run(tables.get("docs-documents", value)) is None
    writes = [lambda: tables.update("docs-documents", value, {}), lambda: tables.delete_document("docs-documents", value),
              lambda: tables.upsert("docs-documents", value, {})]
    if value is not None:  # insert without an ID lets the platform choose one
        writes.append(lambda: tables.insert("docs-documents", {}, id=value))
    for write in writes:
        with pytest.raises(UserError):
            asyncio.run(write())
    assert calls == []


@pytest.mark.parametrize("value", ["0b9f2c1e-7f0e-4a53-9a43-5e8f3a0f7f10", "organization-layout", "type-grant:org:key", "a.b", "a b"])
def test_plain_ids_pass_through_unchanged(calls, value) -> None:
    assert is_plain_id(value)

    async def run():
        await tables.get("t", value, scope="org")
        await tables.update("t", value, {"a": 1}, scope="org")
        await tables.delete_document("t", value, scope="org")
        await tables.upsert("t", value, {"a": 1}, scope="org")
        await tables.upsert("t", id=value, data={"a": 1})
        await tables.insert("t", {"a": 1}, id=value, scope="org")
        await tables.insert("t", {"a": 1})

    asyncio.run(run())
    assert calls == [
        ("get", ("t", value), {"scope": "org"}),
        ("update", ("t", value, {"a": 1}), {"scope": "org"}),
        ("delete_document", ("t", value), {"scope": "org"}),
        ("upsert", ("t", value, {"a": 1}), {"scope": "org"}),
        ("upsert", ("t", value), {"data": {"a": 1}}),
        ("insert", ("t", {"a": 1}, value), {"scope": "org"}),
        ("insert", ("t", {"a": 1}, None), {}),
    ]


def test_no_module_uses_the_sdk_table_client_directly() -> None:
    direct = [
        path.relative_to(ROOT).as_posix()
        for folder in ("functions", "modules") for path in sorted((ROOT / folder).glob("**/*.py"))
        if path.name != "record_tables.py"
        for node in ast.walk(ast.parse(path.read_text()))
        if (isinstance(node, ast.ImportFrom) and ((node.module == "bifrost" and any(a.name in {"tables", "*"} for a in node.names)) or node.module == "bifrost.tables"))
        or (isinstance(node, ast.Import) and any(a.name in {"bifrost", "bifrost.tables"} for a in node.names))
    ]
    assert direct == []
