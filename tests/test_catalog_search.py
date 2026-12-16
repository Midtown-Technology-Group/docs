import asyncio
from types import SimpleNamespace

import pytest
from bifrost import UserError

from functions import catalog
from modules import assets


@pytest.fixture(autouse=True)
def _docs_admin(monkeypatch, request):
    admin = request.node.get_closest_marker('docs_admin') is not None

    async def check():
        return admin
    monkeypatch.setattr(catalog, 'caller_is_docs_admin', check)


@pytest.mark.parametrize(('table_name', 'resource_type', 'route'), [
    ('docs-documents', 'document', 'documents'),
    ('docs-locations', 'location', 'locations'),
    (assets.ASSETS_TABLE, 'flexible_asset', 'flexible-assets'),
    ('docs-passwords', 'password_metadata', 'passwords'),
])
def test_catalog_supplies_citable_destination_links_without_source_secrets(monkeypatch, table_name, resource_type, route):
    calls = []

    async def query(table, **options):
        calls.append(options)
        row = SimpleNamespace(id='record-1', updated_at=None, data={
            'organization_id': 'customer-a', 'name': 'Example record',
            **({'flexible_asset_type_id': 'type-1'} if resource_type == 'flexible_asset' else {}),
            'source_url': 'https://source.invalid/never-use-as-destination',
            'password': 'source-secret-must-not-be-returned',
        })
        return SimpleNamespace(documents=[row] if table == table_name else [])

    monkeypatch.setattr(catalog, 'context', SimpleNamespace(
        org_id='customer-a', is_platform_admin=False,
        organization=SimpleNamespace(is_provider=False),
    ))
    monkeypatch.setattr(catalog, 'tables', SimpleNamespace(query=query))
    result = asyncio.run(catalog.docs_search_catalog('Example'))
    assert len(result['results']) == 1
    match = result['results'][0]
    assert match['resource_type'] == resource_type
    assert match['url'] == f'/apps/bifrost-docs/org/customer-a/{route}/record-1'
    assert all(call['where']['organization_id'] == 'customer-a' for call in calls)
    assert 'source-secret-must-not-be-returned' not in str(result)
    assert 'source.invalid' not in str(result)


def test_catalog_rejects_foreign_scope_before_querying(monkeypatch):
    async def query(*args, **kwargs):
        pytest.fail('Foreign organization must be rejected before table access')

    monkeypatch.setattr(catalog, 'context', SimpleNamespace(
        org_id='customer-a', is_platform_admin=False,
        organization=SimpleNamespace(is_provider=False),
    ))
    monkeypatch.setattr(catalog, 'tables', SimpleNamespace(query=query))
    with pytest.raises(UserError, match='only your own organization'):
        asyncio.run(catalog.docs_search_catalog('Example', organization_id='customer-b'))


def test_per_type_limit_applies_across_all_search_fields(monkeypatch):
    document_queries = []

    async def query(table, **options):
        if table != 'docs-documents':
            return SimpleNamespace(documents=[])
        document_queries.append(options)
        field = next(key for key in options['where'] if key != 'organization_id')
        row = SimpleNamespace(id='name-match' if field == 'name' else 'content-match', updated_at=None,
                              data={'organization_id': 'customer-a', 'name': 'Example'})
        return SimpleNamespace(documents=[row])

    monkeypatch.setattr(catalog, 'context', SimpleNamespace(
        org_id='customer-a', is_platform_admin=False,
        organization=SimpleNamespace(is_provider=False),
    ))
    monkeypatch.setattr(catalog, 'tables', SimpleNamespace(query=query))
    result = asyncio.run(catalog.docs_search_catalog('Example', limit_per_type=1))
    assert len(result['results']) == 1
    assert len(document_queries) == 1


@pytest.mark.parametrize('admin', [False, True])
def test_restricted_rows_are_searched_only_for_docs_administrators(monkeypatch, admin):
    calls = []

    async def query(table, **options):
        calls.append((table, options['where']))
        return SimpleNamespace(documents=[])

    async def check():
        return admin
    monkeypatch.setattr(catalog, 'caller_is_docs_admin', check)
    monkeypatch.setattr(catalog, 'context', SimpleNamespace(
        org_id='customer-a', is_platform_admin=False,
        organization=SimpleNamespace(is_provider=False),
    ))
    monkeypatch.setattr(catalog, 'tables', SimpleNamespace(query=query))
    asyncio.run(catalog.docs_search_catalog('Example'))
    for table, where in calls:
        guarded = table in {'docs-documents', 'docs-passwords', assets.ASSETS_TABLE}
        assert ('restricted' in where) == (guarded and not admin)
        if 'restricted' in where:
            assert where['restricted'] is False


def test_catalog_finds_card_fields_under_the_asset_grant(monkeypatch):
    async def query(table, **options):
        where = options["where"]
        if table != assets.ASSETS_TABLE or where.get("integration_card_search") != {"contains": "8.1.2"}:
            return SimpleNamespace(documents=[])
        assert where["organization_id"] == "customer-a" and where["restricted"] is False
        return SimpleNamespace(documents=[SimpleNamespace(id=key, data={
            "name": "Laptop", "organization_id": "customer-a", "flexible_asset_type_id": key,
            "integration_card_search": "ninjaone\nagent_version · Agent version: 8.1.2\nOther: unrelated",
        }) for key in ("allowed", "denied")])

    async def grants(org):
        return {"allowed"}

    monkeypatch.setattr(catalog, "allowed_types", grants)
    monkeypatch.setattr(catalog, "context", SimpleNamespace(
        org_id="customer-a", is_platform_admin=False, organization=SimpleNamespace(is_provider=False)))
    monkeypatch.setattr(catalog, "tables", SimpleNamespace(query=query))
    results = asyncio.run(catalog.docs_search_catalog("8.1.2"))["results"]
    assert [(row["id"], row["summary"]) for row in results] == [("allowed", "agent_version · Agent version: 8.1.2")]
