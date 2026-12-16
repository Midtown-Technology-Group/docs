import asyncio
import json

import pytest

from modules import docs_secrets


class _Config:
    def __init__(self):
        self.values = {}

    async def get(self, key, default=None, scope="org"):
        return self.values.get((key, scope), default)

    async def set(self, key, value, is_secret=False, scope="org"):
        assert is_secret is True
        self.values[(key, scope)] = value

    async def delete(self, key, scope="org"):
        return self.values.pop((key, scope), None) is not None


def test_keyring_is_created_once_and_round_trips_bound_ciphertext(monkeypatch):
    fake = _Config()
    monkeypatch.setattr(docs_secrets, "config", fake)
    first = asyncio.run(docs_secrets.initialize_keyring())
    second = asyncio.run(docs_secrets.initialize_keyring())
    assert first["created"] is True and second["created"] is False
    keyring = asyncio.run(docs_secrets.load_keyring())
    sealed = docs_secrets.encrypt_with(keyring, "org-a", "docs-passwords", "row-1", {"password": "hunter2", "notes": "", "otp_secret": None})
    assert "hunter2" not in json.dumps(sealed)
    assert sealed["secret_key_version"] == 1
    assert docs_secrets.decrypt_with(keyring, "org-a", "docs-passwords", "row-1", sealed) == {"password": "hunter2"}


def test_ciphertext_cannot_be_moved_to_another_record(monkeypatch):
    fake = _Config()
    monkeypatch.setattr(docs_secrets, "config", fake)
    asyncio.run(docs_secrets.initialize_keyring())
    keyring = asyncio.run(docs_secrets.load_keyring())
    sealed = docs_secrets.encrypt_with(keyring, "org-a", "docs-passwords", "row-1", {"password": "x"})
    with pytest.raises(docs_secrets.UserError, match="altered"):
        docs_secrets.decrypt_with(keyring, "org-b", "docs-passwords", "row-1", sealed)
    with pytest.raises(docs_secrets.UserError, match="altered"):
        docs_secrets.decrypt_with(keyring, "org-a", "docs-passwords", "row-2", sealed)


def test_empty_payload_clears_columns_and_missing_key_fails_closed(monkeypatch):
    monkeypatch.setattr(docs_secrets, "config", _Config())
    with pytest.raises(docs_secrets.UserError, match="initialized"):
        asyncio.run(docs_secrets.load_keyring())
    keyring = (1, {1: b"k" * 32})
    assert docs_secrets.encrypt_with(keyring, "o", "t", "r", {"password": ""}) == {column: None for column in docs_secrets.SECRET_COLUMNS}


def test_totp_matches_rfc6238_vector():
    # RFC 6238 SHA-1 test seed "12345678901234567890" at T=59 -> 94287082 (8 digits)
    seed = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"
    assert docs_secrets.totp_code(seed, at=59, digits=8) == ("94287082", 1)
    code, remaining = docs_secrets.totp_code(seed.lower(), at=1111111109, digits=8)
    assert code == "07081804" and 0 < remaining <= 30


def test_a_keyring_saved_under_the_callers_organization_moves_to_global(monkeypatch):
    fake = _Config()
    monkeypatch.setattr(docs_secrets, "config", fake)
    legacy = json.dumps({"current": 1, "keys": {"1": "a2" * 0 + __import__("base64").b64encode(b"z" * 32).decode()}})
    fake.values[(docs_secrets.KEY_CONFIG, "org")] = legacy
    result = asyncio.run(docs_secrets.initialize_keyring())
    assert result["moved"] is True
    assert fake.values == {(docs_secrets.KEY_CONFIG, "global"): legacy}
    assert asyncio.run(docs_secrets.load_keyring())[1][1] == b"z" * 32
