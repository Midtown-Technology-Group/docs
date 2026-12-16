"""Guards for the public repository: no instance bindings or internal operating details."""

from __future__ import annotations

import re
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
# Built from parts so this file does not match itself.
_PRIVATE_DOMAIN = "go" + "covi"
FORBIDDEN = re.compile("|".join([_PRIVATE_DOMAIN, r"\bco" + r"vi\b", r"/home/[a-z]", r"~/GitHub", r"/tmp/docs-", r"bifrost\.(?!example\.)[a-z0-9-]+\.com"]), re.IGNORECASE)


def _tracked_text_files() -> list[Path]:
    listed = subprocess.run(["git", "ls-files"], cwd=ROOT, capture_output=True, text=True, check=True).stdout.split()
    return [ROOT / name for name in listed if not name.endswith((".png", ".jpg", ".woff", ".woff2", "package-lock.json"))]


def test_tracked_files_carry_no_internal_identifiers() -> None:
    offenders = []
    for path in _tracked_text_files():
        # The fork's CI workflow targets its production instance via vars.BIFROST_URL.
        if path.name == Path(__file__).name or path == ROOT / ".github/workflows/ci.yml" or not path.exists():
            continue
        for number, line in enumerate(path.read_text(errors="ignore").splitlines(), 1):
            if FORBIDDEN.search(line):
                offenders.append(f"{path.relative_to(ROOT)}:{number}")
    assert not offenders, offenders


def test_no_instance_binding_is_committed() -> None:
    assert not (ROOT / ".env").exists() or ".env" in (ROOT / ".gitignore").read_text().split()
    assert "solution_id" not in (ROOT / "bifrost.solution.yaml").read_text()
