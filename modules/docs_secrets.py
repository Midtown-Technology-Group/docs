"""Envelope for Docs secrets (password values, password notes, TOTP seeds).

Secrets are encrypted with AES-256-GCM under a Solution-generated data key kept
in a Bifrost secret config. Each ciphertext is bound (as associated data) to its
organization, table and row ID, so it cannot be copied onto another record.
Plaintext never leaves a workflow except through the audited reveal workflow.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import struct
import time
from typing import Any, Mapping

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from bifrost import UserError, config

from modules.migration_core import attr

KEY_CONFIG = "bifrost_docs_secret_keyring"
ALGORITHM = "AES-256-GCM"
SECRET_COLUMNS = ("secret_algorithm", "secret_key_version", "secret_nonce", "secret_ciphertext")
_MAX_SECRET_CHARS = 20_000


def _b64(data: bytes) -> str:
    return base64.b64encode(data).decode("ascii")


def _unb64(value: str) -> bytes:
    return base64.b64decode(value.encode("ascii"), validate=True)


def associated_data(organization_id: str, table: str, row_id: str) -> bytes:
    return f"bifrost-docs:v1:{organization_id}:{table}:{row_id}".encode()


def parse_keyring(raw: Any) -> tuple[int, dict[int, bytes]]:
    """Keyring JSON: {"current": 1, "keys": {"1": "<base64 32 bytes>"}}."""
    if isinstance(raw, str):
        try:
            raw = json.loads(raw)
        except ValueError as exc:
            raise UserError("The Docs secret keyring is malformed") from exc
    if not isinstance(raw, dict) or not isinstance(raw.get("keys"), dict):
        raise UserError("The Docs secret key has not been initialized")
    keys: dict[int, bytes] = {}
    for version, encoded in raw["keys"].items():
        key = _unb64(str(encoded))
        if len(key) != 32:
            raise UserError("The Docs secret keyring contains an invalid key")
        keys[int(version)] = key
    current = int(raw.get("current") or 0)
    if current not in keys:
        raise UserError("The Docs secret keyring has no current key")
    return current, keys


# The SDK treats scope=None as "the caller's organization"; the keyring must be
# global so every customer organization's reveal can read it.
KEY_SCOPE = "global"


async def load_keyring() -> tuple[int, dict[int, bytes]]:
    return parse_keyring(await config.get(KEY_CONFIG, scope=KEY_SCOPE))


async def initialize_keyring() -> dict[str, Any]:
    """Create the first key once; never overwrite an existing keyring.

    A keyring stored by an earlier release under the caller's organization is
    moved to global scope unchanged, so existing ciphertext stays readable.
    """
    existing = await config.get(KEY_CONFIG, scope=KEY_SCOPE)
    if existing:
        current, keys = parse_keyring(existing)
        return {"created": False, "moved": False, "current_key_version": current, "key_versions": sorted(keys)}
    legacy = await config.get(KEY_CONFIG)
    if legacy:
        current, keys = parse_keyring(legacy)
        await config.set(KEY_CONFIG, legacy if isinstance(legacy, str) else json.dumps(legacy), is_secret=True, scope=KEY_SCOPE)
        if parse_keyring(await config.get(KEY_CONFIG, scope=KEY_SCOPE)) != (current, keys):
            raise UserError("The Docs secret keyring could not be moved to global scope")
        await config.delete(KEY_CONFIG)
        return {"created": False, "moved": True, "current_key_version": current, "key_versions": sorted(keys)}
    keyring = {"current": 1, "keys": {"1": _b64(AESGCM.generate_key(bit_length=256))}}
    await config.set(KEY_CONFIG, json.dumps(keyring), is_secret=True, scope=KEY_SCOPE)
    return {"created": True, "moved": False, "current_key_version": 1, "key_versions": [1]}


def encrypt_with(keyring: tuple[int, dict[int, bytes]], organization_id: str, table: str, row_id: str, payload: dict[str, Any]) -> dict[str, Any]:
    clean = {key: value for key, value in payload.items() if isinstance(value, str) and value}
    if not clean:
        return {column: None for column in SECRET_COLUMNS}
    data = json.dumps(clean, separators=(",", ":"), ensure_ascii=False)
    if len(data) > _MAX_SECRET_CHARS:
        raise UserError("The secret is too large to store")
    current, keys = keyring
    nonce = os.urandom(12)
    ciphertext = AESGCM(keys[current]).encrypt(nonce, data.encode("utf-8"), associated_data(organization_id, table, row_id))
    return {
        "secret_algorithm": ALGORITHM,
        "secret_key_version": current,
        "secret_nonce": _b64(nonce),
        "secret_ciphertext": _b64(ciphertext),
    }


def decrypt_with(keyring: tuple[int, dict[int, bytes]], organization_id: str, table: str, row_id: str, row: dict[str, Any]) -> dict[str, str]:
    if not row.get("secret_ciphertext"):
        return {}
    if row.get("secret_algorithm") != ALGORITHM:
        raise UserError("This secret uses an unsupported algorithm")
    _, keys = keyring
    try:
        key_version = int(row.get("secret_key_version") or 0)
    except (TypeError, ValueError):
        raise UserError("This secret's key version is invalid") from None
    key = keys.get(key_version)
    if key is None:
        raise UserError("This secret's key version is unavailable")
    try:
        plaintext = AESGCM(key).decrypt(_unb64(str(row["secret_nonce"])), _unb64(str(row["secret_ciphertext"])), associated_data(organization_id, table, row_id))
        value = json.loads(plaintext.decode("utf-8"))
        if not isinstance(value, dict):
            raise ValueError("Expected a secret object")
    except Exception:  # InvalidTag and decoding errors look the same to callers
        raise UserError("This secret could not be decrypted; it may have been altered") from None
    return {str(key): str(item) for key, item in value.items() if isinstance(item, str)}


_MISSING_OTP = object()


def source_password_columns(
    keyring: tuple[int, dict[int, bytes]],
    organization_id: str,
    table: str,
    row_id: str,
    attrs: Mapping[str, Any],
    existing: dict[str, Any],
) -> dict[str, Any]:
    """Seal source-owned values and retain the stored seed if REST omitted it."""
    prior = decrypt_with(keyring, organization_id, table, row_id, existing)
    seed = attr(attrs, "otp_secret", "otp_seed", "totp_secret", default=_MISSING_OTP)
    if seed is _MISSING_OTP:
        seed = prior.get("otp_secret")
    payload = {"password": attr(attrs, "password"), "notes": attr(attrs, "notes"), "otp_secret": seed}
    return {
        **encrypt_with(keyring, organization_id, table, row_id, payload),
        "has_password": bool(payload["password"]),
        "has_totp": bool(seed),
        "has_notes": bool(payload["notes"]),
        "itglue_otp_enabled": bool(attr(attrs, "otp_enabled", default=False)),
    }


def totp_code(seed: str, at: float | None = None, step: int = 30, digits: int = 6) -> tuple[str, int]:
    """Current RFC 6238 code and seconds until it changes; the seed never leaves the workflow."""
    normalized = "".join(seed.split()).upper()
    normalized += "=" * (-len(normalized) % 8)
    try:
        key = base64.b32decode(normalized)
    except ValueError as exc:
        raise UserError("The stored one-time password seed is not valid base32") from exc
    now = time.time() if at is None else at
    counter = int(now // step)
    digest = hmac.new(key, struct.pack(">Q", counter), hashlib.sha1).digest()
    offset = digest[-1] & 0x0F
    number = struct.unpack(">I", digest[offset:offset + 4])[0] & 0x7FFFFFFF
    return str(number % (10 ** digits)).zfill(digits), step - int(now % step)
