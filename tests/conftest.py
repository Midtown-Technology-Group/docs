"""Shared fixtures: workflows resolve Docs roles from the role directory."""

from types import SimpleNamespace

import pytest

from modules import docs_access, file_hold, source_orgs


class FakeRoles:
    def __init__(self, admins=("user-1",), editors=("user-1",), readers=()) -> None:
        self.members = {"role-admin": set(admins), "role-editor": set(editors), "role-reader": set(readers)}

    async def list(self):
        return [SimpleNamespace(id="role-admin", name=docs_access.ADMIN_ROLE), SimpleNamespace(id="role-editor", name=docs_access.EDITOR_ROLE),
                SimpleNamespace(id="role-reader", name=docs_access.READER_ROLE)]

    async def list_users(self, role_id):
        return sorted(self.members.get(role_id, set()))


class FakeGrants:
    """Grant table where every organization grants every record type by default."""

    def __init__(self, type_keys=("documents", "passwords", "configurations", "locations", "flexible-assets:*")) -> None:
        self.type_keys = list(type_keys)

    async def query(self, table, where=None, limit=500, offset=0, **_):
        org = (where or {}).get("organization_id")
        rows = [SimpleNamespace(id=f"g-{key}", data={"organization_id": org, "principal_kind": "organization", "principal_id": org, "type_key": key}) for key in self.type_keys]
        return SimpleNamespace(documents=rows[offset:offset + limit])


@pytest.fixture(autouse=True)
def docs_grants(request, monkeypatch):
    if request.module.__name__.endswith("test_docs_access"):
        return None
    grants = FakeGrants()
    monkeypatch.setattr(docs_access, "tables", grants)
    return grants


@pytest.fixture(autouse=True)
def docs_roles(request, monkeypatch):
    """Default caller "user-1" is a Docs Editor and Administrator."""
    if request.module.__name__.endswith("test_docs_access"):
        return None
    roles = FakeRoles()
    monkeypatch.setattr(docs_access, "roles", roles)
    monkeypatch.setattr(docs_access, "_identity", lambda: ("user-1", False))
    return roles


@pytest.fixture(autouse=True)
def _exports_store_inline(monkeypatch):
    """Fakes have no signed-upload endpoint; store finished export files through the faked files SDK."""
    from functions import exports

    async def store(path, content, content_type, scope):
        await exports.files.write_bytes(path, content, location=exports.EXPORT_LOCATION, scope=scope)

    monkeypatch.setattr(exports, "_store_file", store)


class FakeRevisions:
    """In-memory docs-revisions store used by every test."""

    def __init__(self) -> None:
        self.rows: dict[str, dict] = {}

    async def insert(self, table, data, id=None, scope=None, **_):
        self.rows[id] = dict(data)
        return SimpleNamespace(id=id, data=dict(data))

    async def query(self, table, where=None, order_by=None, order_dir="asc", limit=100, **_):
        items = [(key, value) for key, value in self.rows.items() if all(value.get(k) == v for k, v in (where or {}).items())]
        items.sort(key=lambda item: str(item[1].get(order_by) or ""), reverse=order_dir == "desc")
        return SimpleNamespace(documents=[SimpleNamespace(id=key, data=dict(value)) for key, value in items[:limit]])

    async def get(self, table, row_id, **_):
        data = self.rows.get(row_id)
        return SimpleNamespace(id=row_id, data=dict(data)) if data is not None else None

    async def delete_document(self, table, doc_id, scope=None, **_):
        self.rows.pop(doc_id, None)


@pytest.fixture(autouse=True)
def revision_store(monkeypatch):
    from modules import revisions
    store = FakeRevisions()
    monkeypatch.setattr(revisions, "tables", store)
    return store


@pytest.fixture(autouse=True)
def completed_asset_upgrade(request, monkeypatch):
    """Existing workflow tests exercise a fully initialized installation."""
    if request.module.__name__.endswith("test_asset_upgrade"):
        return
    from modules import assets

    class Complete:
        async def get(self, table, row_id):
            assert (table, row_id) == (assets.UPGRADES_TABLE, assets.UPGRADE_ID)
            return SimpleNamespace(data={"state": "complete", "upgrade": assets.VERSION})

    monkeypatch.setattr(assets, "tables", Complete())


@pytest.fixture(autouse=True)
def _no_live_platform(monkeypatch):
    """Tests never reach a real Bifrost instance, even on a machine logged in with the CLI.

    An unstubbed SDK call would otherwise use the developer's stored credentials
    and write to whichever instance they last logged in to.
    """
    import sys

    import bifrost.client

    real = bifrost.client.get_client

    def refuse(*args, **kwargs):
        raise RuntimeError("Tests must not call a live Bifrost instance; stub the SDK call.")

    for name, module in list(sys.modules.items()):
        if module is not None and getattr(module, "get_client", None) is real:
            monkeypatch.setattr(module, "get_client", refuse)


def pytest_configure(config):
    config.addinivalue_line(
        "markers",
        "files_released: run with the IT Glue file hold released, to test the transfer path it gates",
    )
    config.addinivalue_line(
        "markers",
        "descriptions_released: run with image descriptions released, to test the model path they gate",
    )


@pytest.fixture(autouse=True)
def _itglue_file_hold(request, monkeypatch):
    """Both holds are on, as in production, unless a test is marked ``files_released`` or ``descriptions_released``."""
    if request.node.get_closest_marker("files_released") is not None:
        monkeypatch.setattr(file_hold, "itglue_files_held", lambda: False)
    if request.node.get_closest_marker("descriptions_released") is not None:
        monkeypatch.setattr(file_hold, "image_descriptions_held", lambda: False)


@pytest.fixture
def password_journal(monkeypatch):
    """Use the real per-row lock with an in-memory, create-only table."""
    from modules import record_journal

    class Journal:
        def __init__(self):
            self.locks = {}

        async def insert(self, table, data, *, id, scope):
            assert table == record_journal.JOURNAL and data["organization_id"] == scope
            if id in self.locks:
                raise ValueError("Lock already exists")
            self.locks[id] = dict(data)

        async def get(self, table, id, *, scope):
            return self.locks.get(id)

        async def delete_document(self, table, id, *, scope):
            self.locks.pop(id)

    journal = Journal()
    monkeypatch.setattr(record_journal, "tables", journal)
    return journal


@pytest.fixture(autouse=True)
def no_source_merges(request, monkeypatch):
    """No IT Glue organization is merged into another unless a test stores merge rows itself."""
    if request.module.__name__.endswith("test_source_merges"):
        return

    async def none(tables):
        return {}

    monkeypatch.setattr(source_orgs, "load_merges", none)
