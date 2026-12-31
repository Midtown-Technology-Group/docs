"""Daily live checks of domains and SSL certificates, plus organization dashboard tiles.

The imported ``docs-domains`` and ``docs-ssl-certificates`` rows stay the anchor
people link documents and passwords to. This module writes what is true *now*
into ``docs-site-checks`` (one row per anchor, same id), records DNS changes in
``docs-dns-changes``, and summarizes each organization into a
``docs-dash-tiles`` row. IT Glue re-syncs replace anchor rows wholesale, so live
results never live on them.

Registration lookups go straight to each registry's RDAP server (from the IANA
bootstrap), not through an aggregator, so no third party sees the full domain list.
"""

from __future__ import annotations

import asyncio
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any

import httpx

from bifrost import UserError, context, workflow

from modules.record_tables import tables
from modules import dash_tiles, docs_access
from modules import site_checks as sc

CHECKS_TABLE = "docs-site-checks"
CHANGES_TABLE = "docs-dns-changes"
TARGETS = {"domains": "docs-domains", "ssl-certificates": "docs-ssl-certificates"}
TILE_SOURCE = "docs.site-health"
CONCURRENCY = 12
RDAP_PER_REGISTRY = 2
REGISTRATION_REFRESH = timedelta(days=7)
REGISTRATION_SOON_DAYS = 60
DNS_RECENT = timedelta(days=7)
TILE_STALE_HOURS = 36


def _data(row: Any) -> dict[str, Any]:
    value = getattr(row, "data", None)
    return value if isinstance(value, dict) else {}


def _iso(value: datetime) -> str:
    return value.isoformat()


def _parse(value: Any) -> datetime | None:
    try:
        parsed = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except (TypeError, ValueError):
        return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)


async def _all(table: str, where: dict[str, Any] | None = None) -> list[tuple[str, dict[str, Any]]]:
    out: list[tuple[str, dict[str, Any]]] = []
    cursor = ""
    while True:
        page = await tables.query(table, where=where, after_document_id=cursor, limit=500, skip_count=True)
        rows = list(page.documents or [])
        out.extend((str(row.id), _data(row)) for row in rows)
        if len(rows) < 500:
            return out
        cursor = str(rows[-1].id)


def target_host(type_key: str, data: dict[str, Any]) -> tuple[str, int] | None:
    if type_key == "domains":
        return sc.normalize_host(data.get("name"))
    found = sc.normalize_host(data.get("host")) or sc.normalize_host(data.get("name"))
    if found is None:
        recorded = sc.recorded_certificate(data.get("certificate"))
        found = sc.normalize_host(recorded.get("first_host")) if recorded else None
    return found


def recorded_expiry(data: dict[str, Any]) -> Any:
    recorded = sc.recorded_certificate(data.get("certificate"))
    return (recorded or {}).get("not_after") or data.get("valid_until")


def registration_due(previous: dict[str, Any] | None, at: datetime) -> bool:
    if not previous or not previous.get("registration_checked_at"):
        return True
    registration = previous.get("registration") or {}
    if not registration.get("verified"):
        return True
    checked = _parse(previous.get("registration_checked_at"))
    if checked is None or at - checked >= REGISTRATION_REFRESH:
        return True
    left = sc.days_until(registration.get("expires_at"), at)
    return left is not None and left <= REGISTRATION_SOON_DAYS


class Run:
    """Shared state for one batch of checks."""

    def __init__(self, client: httpx.AsyncClient, services: dict[str, str], at: datetime):
        self.client = client
        self.services = services
        self.at = at
        self.limit = asyncio.Semaphore(CONCURRENCY)
        self.registries: dict[str, asyncio.Semaphore] = {}

    def registry_slot(self, domain: str) -> asyncio.Semaphore:
        base = self.services.get(domain.rsplit(".", 1)[-1], "")
        return self.registries.setdefault(base, asyncio.Semaphore(RDAP_PER_REGISTRY))


async def check_target(run: Run, type_key: str, target_id: str, data: dict[str, Any], previous: dict[str, Any] | None,
                       force_registration: bool = False) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    """Build the docs-site-checks row for one anchor. Returns (row, dns changes)."""
    at = run.at
    base = {
        "organization_id": data.get("organization_id"),
        "type_key": type_key,
        "target_id": target_id,
        "target_name": data.get("name"),
        "restricted": bool(data.get("restricted")),
        "checked_at": _iso(at),
    }
    parsed = target_host(type_key, data)
    if parsed is None:
        expiry = recorded_expiry(data) if type_key == "ssl-certificates" else None
        status, findings = sc.assess({"reachable": False, "error": "No checkable hostname on this record"}, None, None, at=at, recorded_expiry=expiry)
        problems = [item for item in findings if item["level"] in {"warning", "critical"}]
        summary = problems[0]["text"] if problems else ("Healthy" if status == "ok" else findings[0]["text"])
        return {**base, "host": None, "status": status, "summary": summary, "findings": findings, "cert_expires_at": expiry}, []
    host, port = parsed
    tls = registration = web = None
    changes: list[dict[str, Any]] = []
    dns_fields: dict[str, Any] = {}
    previous = previous or {}
    async with run.limit:
        if type_key == "domains":
            snapshot = await sc.dns_snapshot(host)
            records = snapshot["records"]
            dns_fields = {"dns": records, "dns_errors": snapshot["errors"], "dns_checked_at": _iso(at),
                          "dns_fingerprint": snapshot["fingerprint"] or previous.get("dns_fingerprint"),
                          "dns_changed_at": previous.get("dns_changed_at")}
            prior = str(previous.get("dns_fingerprint") or "")
            # A fingerprint from an older comparison rule is re-based silently, not reported as a change.
            if snapshot["fingerprint"] and prior.startswith(sc.FINGERPRINT_VERSION) and snapshot["fingerprint"] != prior:
                changes = sc.diff_dns(previous.get("dns"), records)
                if changes:
                    dns_fields["dns_changed_at"] = _iso(at)
            if snapshot["errors"] and previous.get("dns"):
                dns_fields["dns"] = previous.get("dns")  # keep the last complete snapshot
            has_address = bool(records.get("A") or records.get("AAAA"))
            if has_address:
                tls, web = await asyncio.gather(sc.check_tls(host, port), sc.check_web(run.client, host, True))
                landed = sc.normalize_host(str((web or {}).get("final_url") or "")) if str((web or {}).get("final_url") or "").startswith("https://") else None
                if not (tls or {}).get("reachable") and landed and landed[0] != host:
                    tls = await sc.check_tls(*landed)  # the site lives elsewhere (e.g. www.); check the certificate it serves
            else:
                web = {"state": "no_site", "detail": "No A or AAAA record"}
            if force_registration or registration_due(previous, at):
                async with run.registry_slot(host):
                    registration = await sc.check_registration(run.client, run.services, host)
                registration_checked_at = _iso(at)
            else:
                registration = previous.get("registration")
                registration_checked_at = previous.get("registration_checked_at")
        else:
            tls = await sc.check_tls(host, port)
            registration_checked_at = None
    changed_at = _parse(dns_fields.get("dns_changed_at"))
    recent = bool(changed_at and at - changed_at <= DNS_RECENT)
    expiry = recorded_expiry(data) if type_key == "ssl-certificates" else None
    status, findings = sc.assess(tls, registration if type_key == "domains" else None, web, recent, at, recorded_expiry=expiry)
    problems = [item for item in findings if item["level"] in {"warning", "critical"}]
    live = bool((tls or {}).get("reachable")) or type_key == "domains"
    summary = problems[0]["text"] if problems else ("Not reachable from Bifrost" if status == "unknown" else "Healthy")
    row = {
        **base,
        "host": host, "port": port, "status": status, "summary": summary, "findings": findings,
        "tls": tls,
        "cert_expires_at": (tls or {}).get("not_after") or expiry,
        "cert_live": bool((tls or {}).get("reachable")),
        "cert_issuer": (tls or {}).get("issuer"),
        "cert_trusted": (tls or {}).get("trusted"),
        "cert_hostname_match": (tls or {}).get("hostname_match"),
        **dns_fields,
    }
    if type_key == "domains":
        reg = registration or {}
        row.update(registration=registration, registration_checked_at=registration_checked_at,
                   registration_expires_at=reg.get("expires_at"), registrar=reg.get("registrar"),
                   nameservers=reg.get("nameservers"), web=web,
                   web_state=(web or {}).get("state"), web_status=(web or {}).get("status"),
                   web_title=(web or {}).get("title"), web_final_url=(web or {}).get("final_url"))
    return row, changes


async def _bootstrap(client: httpx.AsyncClient) -> dict[str, str]:
    try:
        response = await client.get(sc.RDAP_BOOTSTRAP_URL)
        response.raise_for_status()
        return sc.rdap_services(response.json())
    except (httpx.HTTPError, ValueError):
        return {}


async def _store(target_id: str, row: dict[str, Any], changes: list[dict[str, Any]], data: dict[str, Any], at: datetime) -> None:
    await tables.upsert(CHECKS_TABLE, target_id, row)
    if changes:
        await tables.insert(CHANGES_TABLE, {
            "organization_id": data.get("organization_id"), "type_key": "domains", "restricted": bool(data.get("restricted")),
            "domain_id": target_id, "domain_name": data.get("name"), "detected_at": _iso(at), "changes": changes,
        }, id=str(uuid.uuid4()))


def tile_for(organization_id: str, checks: list[dict[str, Any]], at: datetime) -> dict[str, Any]:
    """Fields for ``dash_tiles.put``."""
    domains = [c for c in checks if c.get("type_key") == "domains"]
    certs = [c for c in checks if c.get("type_key") == "ssl-certificates"]
    critical = [c for c in checks if c.get("status") == "critical"]
    warning = [c for c in checks if c.get("status") == "warning"]
    recent = [c for c in domains if (_parse(c.get("dns_changed_at")) or datetime.min.replace(tzinfo=timezone.utc)) >= at - DNS_RECENT]
    status = "critical" if critical else "warning" if warning else "ok"
    attention = len(critical) + len(warning)
    parts = [f"{len(domains)} domain{'s' if len(domains) != 1 else ''}", f"{len(certs)} certificate{'s' if len(certs) != 1 else ''}"]
    if recent:
        parts.append(f"DNS changed on {len(recent)}")
    # The tile is readable by every Docs role, so it names only unrestricted records.
    focus = [c for c in (critical or warning) if not c.get("restricted")][:1]
    return {
        "type_key": "domains",
        "restricted": False,
        "title": "Domains & certificates",
        "status": status,
        "value": f"{attention} need{'s' if attention == 1 else ''} attention" if attention else "All healthy",
        "message": f"{focus[0].get('target_name')}: {focus[0].get('summary')}" if focus else ("Open the list for details" if attention else " · ".join(parts)),
        "detail": " · ".join(parts),
        "link": f"/org/{organization_id}/domains",
        "at": at,
        "stale_after_hours": TILE_STALE_HOURS,
        "sort": 10,
    }


def tile_id(organization_id: str, source_key: str) -> str:
    return dash_tiles.tile_id(organization_id, source_key)


async def _put_tile(organization_id: str, checks: list[dict[str, Any]], at: datetime) -> None:
    await dash_tiles.put(organization_id, TILE_SOURCE, **tile_for(organization_id, checks, at))


@workflow(name="docs_site_checks_run", description="Check every domain and SSL certificate live (TLS, registration, DNS, website) and refresh the dashboard tiles. Runs daily.",
          category="Bifrost Docs")
async def docs_site_checks_run(organization_id: str | None = None, force_registration: bool = False) -> dict[str, Any]:
    at = sc.now()
    org_filter = str(organization_id or "").strip() or None
    if not docs_access.caller_is_provider():
        # Customer-org callers (the workflow role list admits customer Docs
        # Administrators) may only refresh their own organization.
        await docs_access.require_docs_admin("Running site checks")
        own = str(getattr(context, "org_id", "") or "").strip()
        if not own or (org_filter and org_filter != own):
            raise UserError("Site checks for another organization are restricted to provider administrators")
        org_filter = own
    targets: list[tuple[str, str, dict[str, Any]]] = []
    for type_key, table in TARGETS.items():
        for row_id, data in await _all(table, {"organization_id": org_filter} if org_filter else None):
            if not data.get("archived") and data.get("organization_id"):
                targets.append((type_key, row_id, data))
    existing = {row_id: data for row_id, data in await _all(CHECKS_TABLE, {"organization_id": org_filter} if org_filter else None)}
    counts = {"checked": 0, "failed": 0, "dns_changes": 0}
    async with httpx.AsyncClient(timeout=sc.HTTP_TIMEOUT, follow_redirects=False) as client:
        run = Run(client, await _bootstrap(client), at)

        async def one(type_key: str, row_id: str, data: dict[str, Any]) -> dict[str, Any] | None:
            try:
                row, changes = await check_target(run, type_key, row_id, data, existing.get(row_id), force_registration)
                await _store(row_id, row, changes, data, at)
                counts["checked"] += 1
                counts["dns_changes"] += int(bool(changes))
                return row
            except Exception:  # noqa: BLE001 - one bad record must not stop the run
                counts["failed"] += 1
                return existing.get(row_id)

        results = await asyncio.gather(*(one(*target) for target in targets))
    live_ids = {row_id for _, row_id, _ in targets}
    removed = 0
    for row_id in set(existing) - live_ids:
        await tables.delete_document(CHECKS_TABLE, row_id)
        removed += 1
    by_org: dict[str, list[dict[str, Any]]] = {}
    for result in results:
        if result:
            by_org.setdefault(str(result.get("organization_id")), []).append(result)
    for org_id, checks in by_org.items():
        await _put_tile(org_id, checks, at)
    statuses: dict[str, int] = {}
    for result in results:
        if result:
            statuses[result.get("status", "unknown")] = statuses.get(result.get("status", "unknown"), 0) + 1
    return {**counts, "targets": len(targets), "removed": removed, "organizations": len(by_org), "statuses": statuses,
            "registries": len(run.services), "seconds": int((sc.now() - at).total_seconds())}


@workflow(name="docs_site_check_now", description="Re-check one domain or SSL certificate live and return the result.", category="Bifrost Docs")
async def docs_site_check_now(type_key: str, target_id: str) -> dict[str, Any]:
    await docs_access.require_editor("Checking a domain or certificate")
    table = TARGETS.get(str(type_key or ""))
    if not table:
        raise UserError("Choose a domain or an SSL certificate to check")
    row = await tables.get(table, str(target_id or "").strip())
    data = _data(row) if row is not None else {}
    org_id = str(data.get("organization_id") or "")
    if not org_id or (not docs_access.caller_is_provider() and org_id != str(getattr(context, "org_id", "") or "")):
        raise UserError("Record not found")
    await docs_access.require_type(org_id, type_key)
    await docs_access.require_unrestricted_or_admin(data, "This record")
    previous_row = await tables.get(CHECKS_TABLE, str(target_id))
    at = sc.now()
    async with httpx.AsyncClient(timeout=sc.HTTP_TIMEOUT, follow_redirects=False) as client:
        run = Run(client, await _bootstrap(client) if type_key == "domains" else {}, at)
        result, changes = await check_target(run, type_key, str(target_id), data, _data(previous_row) if previous_row else None, force_registration=True)
    await _store(str(target_id), result, changes, data, at)
    checks = [check for _, check in await _all(CHECKS_TABLE, {"organization_id": org_id})]
    await _put_tile(org_id, checks, at)
    return result
