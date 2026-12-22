import asyncio
from types import SimpleNamespace

import pytest
from bifrost import ExecutionContext

from modules import docs_access


class _Roles:
    def __init__(self, members):
        self.members = members
        self.calls = 0

    async def list(self):
        return [SimpleNamespace(id="r-editor", name="Bifrost Docs Editor"), SimpleNamespace(id="r-admin", name=docs_access.ADMIN_ROLE)]

    async def list_users(self, role_id):
        self.calls += 1
        return self.members.get(role_id, [])


def _ctx(monkeypatch, *, user="u-1", original=None, platform=False, original_platform=False):
    monkeypatch.setattr(docs_access, "context", SimpleNamespace(user_id=user, original_user_id=original, is_platform_admin=platform, original_user_is_platform_admin=original_platform))


def test_docs_administrator_membership_is_resolved_for_the_original_caller(monkeypatch):
    _ctx(monkeypatch, user="service-identity", original="u-1")
    monkeypatch.setattr(docs_access, "roles", _Roles({"r-admin": ["u-1"]}))
    assert asyncio.run(docs_access.caller_is_docs_admin()) is True


def test_editor_is_not_a_docs_administrator(monkeypatch):
    _ctx(monkeypatch, user="u-2")
    monkeypatch.setattr(docs_access, "roles", _Roles({"r-admin": ["u-1"], "r-editor": ["u-2"]}))
    assert asyncio.run(docs_access.caller_is_docs_admin()) is False
    with pytest.raises(docs_access.UserError, match="restricted"):
        asyncio.run(docs_access.require_unrestricted_or_admin({"restricted": True}))


def test_platform_admin_needs_no_role_lookup(monkeypatch):
    _ctx(monkeypatch, user="u-9", original="u-9", original_platform=True)
    fake = _Roles({})
    monkeypatch.setattr(docs_access, "roles", fake)
    assert asyncio.run(docs_access.caller_is_docs_admin()) is True
    assert fake.calls == 0


def test_missing_role_fails_closed(monkeypatch):
    _ctx(monkeypatch, user="u-1")

    class NoRoles:
        async def list(self):
            return []
    monkeypatch.setattr(docs_access, "roles", NoRoles())
    assert asyncio.run(docs_access.caller_is_docs_admin()) is False


def test_run_as_identity_does_not_lend_its_authority(monkeypatch):
    # The acting identity is a platform admin and a Docs Administrator; the original caller is neither.
    _ctx(monkeypatch, user="service-admin", original="u-editor", platform=True, original_platform=False)
    monkeypatch.setattr(docs_access, "roles", _Roles({"r-admin": ["service-admin"], "r-editor": ["u-editor"]}))
    assert asyncio.run(docs_access.caller_is_docs_admin()) is False
    assert asyncio.run(docs_access.caller_can_edit()) is True


def test_reader_cannot_edit(monkeypatch):
    _ctx(monkeypatch, user="u-reader")
    monkeypatch.setattr(docs_access, "roles", _Roles({"r-admin": [], "r-editor": []}))
    with pytest.raises(docs_access.UserError, match="Editor"):
        asyncio.run(docs_access.require_editor("Creating a draft"))


def test_unclassified_rows_are_treated_as_restricted(monkeypatch):
    _ctx(monkeypatch, user="u-editor")
    monkeypatch.setattr(docs_access, "roles", _Roles({"r-admin": [], "r-editor": ["u-editor"]}))
    with pytest.raises(docs_access.UserError):
        asyncio.run(docs_access.require_unrestricted_or_admin({}))
    asyncio.run(docs_access.require_unrestricted_or_admin({"restricted": False}))


def test_grant_file_prefixes_match_the_managed_file_layout() -> None:
    from modules.docs_access import grant_file_prefixes
    assert grant_file_prefixes("org-a", "passwords") == {"itglue_path_prefix": "org-a/itglue/passwords", "bifrost_path_prefix": "org-a/bifrost/passwords"}
    assert grant_file_prefixes("org-a", "ssl-certificates")["itglue_path_prefix"] == "org-a/itglue/ssl_certificates"
    assert grant_file_prefixes("org-a", "flexible-assets:*")["bifrost_path_prefix"] == "org-a/bifrost/flexible_assets"
    assert grant_file_prefixes("org-a", "3f6d2c1a-8b4e-4f7a-9c2d-5e1b7a8c9d01")["itglue_path_prefix"] == "org-a/itglue/flexible_assets"


def test_file_policies_require_type_prefixes_for_customer_users() -> None:
    import pathlib
    import yaml
    root = pathlib.Path(__file__).resolve().parents[1] / ".bifrost"
    policies = yaml.safe_load((root / "file-policies.yaml").read_text())["file_policies"]
    claims = {claim["name"] for claim in yaml.safe_load((root / "claims.yaml").read_text())["claims"].values()}
    assert {"docs_type_itglue_file_paths", "docs_type_bifrost_file_paths"} <= claims
    for policy in policies.values():
        text = yaml.safe_dump(policy["policies"])
        if "docs_allowed_file_paths" in text:
            assert "docs_type_itglue_file_paths" in text and "docs_type_bifrost_file_paths" in text, policy["location"]

def test_audit_actor_prefers_the_original_caller_identity() -> None:
    run_as = SimpleNamespace(
        user_id="run-as-user", original_user_id="caller-1", original_user_name="Caller One",
        name="Run As", email="runas@example.test",
    )
    assert docs_access.audit_actor(run_as) == ("caller-1", "Caller One")

    unnamed = SimpleNamespace(
        user_id="run-as-user", original_user_id="caller-1",
        name="Run As", email="runas@example.test",
    )
    assert docs_access.audit_actor(unnamed) == ("caller-1", None)

    direct = SimpleNamespace(user_id="caller-2", name="Pat", email="pat@example.test")
    assert docs_access.audit_actor(direct) == ("caller-2", "Pat")


@pytest.mark.parametrize(
    ("original_user_id", "name", "expected"),
    [
        ("effective-user", "Pat", ("effective-user", "Pat")),
        ("effective-user", "", ("effective-user", "pat@example.test")),
        ("original-user", "Pat", ("original-user", None)),
    ],
)
def test_audit_actor_from_sdk_context(original_user_id, name, expected):
    ctx = ExecutionContext(
        user_id="effective-user", original_user_id=original_user_id,
        name=name, email="pat@example.test", scope="GLOBAL", organization=None,
        is_platform_admin=False, is_function_key=False, execution_id="execution-1",
    )
    assert docs_access.audit_actor(ctx) == expected
