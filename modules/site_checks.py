"""Live checks for domains and certificates: TLS, registration (RDAP), DNS, web.

Every probe is bounded by a timeout and never raises; a failure becomes an
``error`` entry in its result. Only public addresses are contacted: a host that
resolves to a private, loopback, link-local or otherwise reserved address is
reported as not reachable from Bifrost, so record fields cannot be used to make
the worker probe internal services.
"""

from __future__ import annotations

import asyncio
import hashlib
import ipaddress
import json
import re
import socket
import ssl
import time
from datetime import datetime, timezone
from typing import Any
from urllib.parse import urljoin, urlsplit

import dns.asyncresolver
import dns.exception
import dns.resolver
import httpx
from cryptography import x509
from cryptography.hazmat.primitives.serialization import Encoding
from cryptography.x509.oid import ExtensionOID, NameOID

_DER = Encoding.DER

RDAP_BOOTSTRAP_URL = "https://data.iana.org/rdap/dns.json"
TLS_TIMEOUT = 8.0
HTTP_TIMEOUT = 10.0
DNS_TIMEOUT = 5.0
MAX_REDIRECTS = 5
MAX_BODY_BYTES = 256 * 1024
DNS_TYPES = ("A", "AAAA", "MX", "NS", "TXT", "CAA")
USER_AGENT = "Mozilla/5.0 (compatible; BifrostDocsMonitor/1.0)"

# Days left at which an expiry becomes a warning or critical.
CERT_WARN_DAYS, CERT_CRIT_DAYS = 30, 7
REG_WARN_DAYS, REG_CRIT_DAYS = 45, 14

_HOST_RE = re.compile(r"^(?=.{1,253}$)(?!-)[a-z0-9-]{1,63}(?<!-)(\.(?!-)[a-z0-9-]{1,63}(?<!-))*\.?$")
_TITLE_RE = re.compile(rb"<title[^>]*>(.*?)</title>", re.IGNORECASE | re.DOTALL)
_CHALLENGE_TITLES = ("just a moment", "attention required", "access denied", "ddos-guard", "checking your browser")


def now() -> datetime:
    return datetime.now(timezone.utc)


# ------------------------------------------------------------------ targets


def normalize_host(value: Any) -> tuple[str, int] | None:
    """``https://Example.com:8443/x`` -> ("example.com", 8443). None when it is not a hostname or IP."""
    text = str(value or "").strip().lower()
    if not text:
        return None
    if "://" not in text:
        text = f"https://{text}"
    try:
        parts = urlsplit(text)
        host, port = (parts.hostname or "").rstrip("."), parts.port or 443
    except ValueError:
        return None
    if host.startswith("*."):
        host = host[2:]
    try:
        ipaddress.ip_address(host)
        return host, port
    except ValueError:
        pass
    if not _HOST_RE.match(host) or "." not in host:
        return None
    return host, port


def is_public_ip(value: str) -> bool:
    try:
        address = ipaddress.ip_address(value)
    except ValueError:
        return False
    if isinstance(address, ipaddress.IPv6Address) and address.ipv4_mapped:
        address = address.ipv4_mapped
    return address.is_global and not address.is_multicast


async def resolve_public(host: str) -> tuple[list[str], str | None]:
    """Addresses for ``host``; an error when it has none or any is not public."""
    try:
        ipaddress.ip_address(host)
        addresses = [host]
    except ValueError:
        try:
            infos = await asyncio.wait_for(asyncio.get_running_loop().getaddrinfo(host, None, type=socket.SOCK_STREAM), DNS_TIMEOUT)
        except (OSError, asyncio.TimeoutError):
            return [], "does not resolve"
        addresses = sorted({info[4][0] for info in infos})
    if not addresses:
        return [], "does not resolve"
    if not all(is_public_ip(address) for address in addresses):
        return addresses, "resolves to a private or reserved address (not reachable from Bifrost)"
    return addresses, None


# ------------------------------------------------------------------ TLS


def _name_attr(name: x509.Name, oid: Any) -> str | None:
    values = name.get_attributes_for_oid(oid)
    return str(values[0].value) if values else None


def _not_after(cert: x509.Certificate) -> datetime:
    value = getattr(cert, "not_valid_after_utc", None)
    return value if value is not None else cert.not_valid_after.replace(tzinfo=timezone.utc)


def _not_before(cert: x509.Certificate) -> datetime:
    value = getattr(cert, "not_valid_before_utc", None)
    return value if value is not None else cert.not_valid_before.replace(tzinfo=timezone.utc)


def host_matches(host: str, names: list[str]) -> bool:
    host = host.lower().rstrip(".")
    for name in names:
        name = name.lower().rstrip(".")
        if name == host:
            return True
        if name.startswith("*.") and host.count(".") == name.count(".") and host.endswith(name[1:]):
            return True
    return False


def describe_certificate(der: bytes, host: str) -> dict[str, Any]:
    cert = x509.load_der_x509_certificate(der)
    try:
        extension: Any = cert.extensions.get_extension_for_oid(ExtensionOID.SUBJECT_ALTERNATIVE_NAME).value
        sans = [str(name) for name in extension.get_values_for_type(x509.DNSName)]
    except x509.ExtensionNotFound:
        sans = []
    common_name = _name_attr(cert.subject, NameOID.COMMON_NAME)
    names = sans or ([common_name] if common_name else [])
    return {
        "subject": common_name,
        "issuer": _name_attr(cert.issuer, NameOID.ORGANIZATION_NAME) or _name_attr(cert.issuer, NameOID.COMMON_NAME),
        "issuer_cn": _name_attr(cert.issuer, NameOID.COMMON_NAME),
        "not_before": _not_before(cert).isoformat(),
        "not_after": _not_after(cert).isoformat(),
        "serial": format(cert.serial_number, "x"),
        "sans": sans[:50],
        "hostname_match": host_matches(host, names),
        "sha256": hashlib.sha256(der).hexdigest(),
    }


def _handshake(address: str, host: str, port: int, verify: bool) -> bytes:
    context = ssl.create_default_context()
    if not verify:
        context.check_hostname = False
        context.verify_mode = ssl.CERT_NONE
    server_name = None if _is_ip(host) else host
    with socket.create_connection((address, port), timeout=TLS_TIMEOUT) as sock:
        with context.wrap_socket(sock, server_hostname=server_name) as tls:
            der = tls.getpeercert(binary_form=True)
    if not der:
        raise ssl.SSLError("no certificate presented")
    return der


def _is_ip(value: str) -> bool:
    try:
        ipaddress.ip_address(value)
        return True
    except ValueError:
        return False


async def check_tls(host: str, port: int = 443) -> dict[str, Any]:
    started = time.monotonic()
    addresses, problem = await resolve_public(host)
    if problem:
        return {"reachable": False, "error": f"{host} {problem}"}
    address = addresses[0]
    trusted, trust_error = True, None
    try:
        der = await asyncio.to_thread(_handshake, address, host, port, True)
    except ssl.SSLCertVerificationError as exc:
        trusted, trust_error = False, (exc.verify_message or str(exc))[:200]
        try:
            der = await asyncio.to_thread(_handshake, address, host, port, False)
        except Exception as inner:  # noqa: BLE001 - every failure is a result
            return {"reachable": False, "error": f"TLS failed: {type(inner).__name__}"}
    except (OSError, ssl.SSLError) as exc:
        return {"reachable": False, "error": f"No TLS on {host}:{port} ({type(exc).__name__})"}
    try:
        details = describe_certificate(der, host)
    except Exception as exc:  # noqa: BLE001
        return {"reachable": True, "error": f"Certificate could not be read ({type(exc).__name__})"}
    return {"reachable": True, "trusted": trusted, "trust_error": trust_error, "address": address, "port": port,
            "ms": int((time.monotonic() - started) * 1000), **details}


# ------------------------------------------------------------------ RDAP


def rdap_services(bootstrap: dict[str, Any]) -> dict[str, str]:
    """IANA bootstrap -> {tld: base URL}, preferring https."""
    out: dict[str, str] = {}
    for entry in bootstrap.get("services") or []:
        if not isinstance(entry, list) or len(entry) < 2:
            continue
        tlds, urls = entry[0], entry[1]
        url = next((u for u in urls if str(u).startswith("https://")), urls[0] if urls else None)
        if not url:
            continue
        for tld in tlds:
            out[str(tld).lower()] = url if url.endswith("/") else f"{url}/"
    return out


def _vcard_name(entity: dict[str, Any]) -> str | None:
    card = entity.get("vcardArray")
    if isinstance(card, list) and len(card) > 1 and isinstance(card[1], list):
        for item in card[1]:
            if isinstance(item, list) and len(item) > 3 and item[0] == "fn" and item[3]:
                return str(item[3])
    return None


def parse_rdap(payload: dict[str, Any]) -> dict[str, Any]:
    events = {str(e.get("eventAction")): e.get("eventDate") for e in payload.get("events") or [] if isinstance(e, dict)}
    registrar = None
    for entity in payload.get("entities") or []:
        if isinstance(entity, dict) and "registrar" in (entity.get("roles") or []):
            registrar = _vcard_name(entity)
            break
    nameservers = sorted({str(ns.get("ldhName") or "").lower().rstrip(".") for ns in payload.get("nameservers") or [] if isinstance(ns, dict) and ns.get("ldhName")})
    return {
        "expires_at": events.get("expiration"),
        "registered_at": events.get("registration"),
        "updated_at": events.get("last changed"),
        "registrar": registrar,
        "nameservers": nameservers,
        "statuses": [str(s) for s in payload.get("status") or []][:20],
    }


async def check_registration(client: httpx.AsyncClient, services: dict[str, str], domain: str) -> dict[str, Any]:
    """Registration of ``domain``; for a subdomain, of the nearest registered parent."""
    tld = domain.rsplit(".", 1)[-1]
    base = services.get(tld)
    if not base:
        return {"verified": False, "error": f".{tld} publishes no registration data (RDAP)"}
    labels = domain.split(".")
    for start in range(0, max(1, len(labels) - 1)):
        candidate = ".".join(labels[start:])
        result = await _rdap_lookup(client, base, candidate)
        if result.get("registered") is False and len(labels) - start > 2:
            continue  # a subdomain is not registered itself; try its parent
        if result.get("verified") and candidate != domain:
            result["registered_domain"] = candidate
        return result
    return {"verified": True, "registered": False, "error": "Not registered"}


async def _rdap_lookup(client: httpx.AsyncClient, base: str, domain: str) -> dict[str, Any]:
    try:
        response = await client.get(urljoin(base, f"domain/{domain}"), headers={"accept": "application/rdap+json"})
    except httpx.HTTPError as exc:
        return {"verified": False, "error": f"Registry did not answer ({type(exc).__name__})"}
    if response.status_code == 404:
        return {"verified": True, "registered": False, "error": "Not registered"}
    if response.status_code == 429:
        return {"verified": False, "error": "Registry rate limit; will retry"}
    if response.status_code >= 400:
        return {"verified": False, "error": f"Registry returned HTTP {response.status_code}"}
    try:
        return {"verified": True, "registered": True, **parse_rdap(response.json())}
    except ValueError:
        return {"verified": False, "error": "Registry returned unreadable data"}


# ------------------------------------------------------------------ DNS


def _record_text(rtype: str, item: Any) -> str:
    if rtype == "TXT":
        return b"".join(item.strings).decode("utf-8", "replace")
    if rtype == "MX":
        return f"{item.preference} {str(item.exchange).rstrip('.').lower()}"
    return item.to_text().rstrip(".").lower() if rtype in {"NS", "CNAME"} else item.to_text()


async def dns_snapshot(domain: str, resolver: Any | None = None) -> dict[str, Any]:
    active: Any = resolver or dns.asyncresolver.Resolver()
    active.lifetime = DNS_TIMEOUT
    records: dict[str, list[str]] = {}
    errors: list[str] = []

    async def lookup(name: str, rtype: str, key: str) -> None:
        try:
            answer = await active.resolve(name, rtype)
            records[key] = sorted({_record_text(rtype, item) for item in answer})
        except (dns.resolver.NXDOMAIN, dns.resolver.NoAnswer, dns.resolver.NoNameservers):
            records[key] = []
        except (dns.exception.Timeout, dns.exception.DNSException) as exc:
            errors.append(f"{key}: {type(exc).__name__}")

    await asyncio.gather(*(lookup(domain, rtype, rtype) for rtype in DNS_TYPES), lookup(f"_dmarc.{domain}", "TXT", "DMARC"))
    txt = records.get("TXT") or []
    records["SPF"] = [value for value in txt if value.lower().startswith("v=spf1")]
    return {"records": records, "errors": errors, "fingerprint": dns_fingerprint(records) if not errors else None}


FINGERPRINT_VERSION = "v3:"
POOL = "(address pool)"
POOL_SIZE = 4


def _network(value: str) -> str:
    """Address records compare by network: CDNs and object stores rotate addresses within one block on every lookup."""
    try:
        address = ipaddress.ip_address(value)
    except ValueError:
        return value
    prefix = 16 if address.version == 4 else 32
    return str(ipaddress.ip_network(f"{address}/{prefix}", strict=False))


def comparable(records: dict[str, list[str]]) -> dict[str, list[str]]:
    out = {key: sorted(set(values)) for key, values in records.items() if key != "SPF"}  # SPF is derived from TXT
    for key in ("A", "AAAA"):
        if key in out:
            # Four or more addresses is a load-balanced pool (S3, CDNs) that rotates across many networks;
            # only a move into or out of a pool is a change.
            out[key] = [POOL] if len(out[key]) >= POOL_SIZE else sorted({_network(value) for value in out[key]})
    return out


def dns_fingerprint(records: dict[str, list[str]]) -> str:
    return FINGERPRINT_VERSION + hashlib.sha256(json.dumps(comparable(records), sort_keys=True).encode()).hexdigest()


def diff_dns(before: dict[str, list[str]] | None, after: dict[str, list[str]]) -> list[dict[str, Any]]:
    """Meaningful changes only: a rotated address inside the same network is not one."""
    if not before:
        return []
    old_view, new_view = comparable(before), comparable(after)
    changes = []
    for key in sorted(set(old_view) | set(new_view)):
        if set(old_view.get(key) or []) == set(new_view.get(key) or []):
            continue
        old, new = set(before.get(key) or []), set(after.get(key) or [])
        changes.append({"record_type": key, "added": sorted(new - old), "removed": sorted(old - new)})
    return changes


# ------------------------------------------------------------------ web


def page_title(body: bytes) -> str | None:
    match = _TITLE_RE.search(body)
    if not match:
        return None
    text = re.sub(r"\s+", " ", match.group(1).decode("utf-8", "replace")).strip()
    from html import unescape
    return unescape(text)[:200] or None


def looks_protected(status: int, headers: httpx.Headers, title: str | None) -> bool:
    if headers.get("cf-mitigated") == "challenge":
        return True
    return status in {403, 429, 503} and bool(title) and any(marker in title.lower() for marker in _CHALLENGE_TITLES)


async def fetch_page(client: httpx.AsyncClient, url: str) -> dict[str, Any]:
    """GET with manual redirects so every hop is checked for a public address."""
    started = time.monotonic()
    hops: list[str] = []
    for _ in range(MAX_REDIRECTS + 1):
        host = urlsplit(url).hostname or ""
        _, problem = await resolve_public(host)
        if problem:
            return {"ok": False, "url": url, "error": f"{host} {problem}", "redirects": hops}
        try:
            async with client.stream("GET", url, headers={"user-agent": USER_AGENT, "accept": "text/html,*/*"}) as response:
                if response.is_redirect and response.headers.get("location"):
                    hops.append(url)
                    url = urljoin(url, response.headers["location"])
                    continue
                body = b""
                async for chunk in response.aiter_bytes():
                    body += chunk
                    if len(body) >= MAX_BODY_BYTES:
                        break
                title = page_title(body) if "html" in response.headers.get("content-type", "html") else None
                return {"ok": True, "url": url, "status": response.status_code, "title": title, "redirects": hops,
                        "server": response.headers.get("server"), "protected": looks_protected(response.status_code, response.headers, title),
                        "ms": int((time.monotonic() - started) * 1000)}
        except httpx.HTTPError as exc:
            return {"ok": False, "url": url, "error": type(exc).__name__, "redirects": hops}
    return {"ok": False, "url": url, "error": "Too many redirects", "redirects": hops}


async def check_web(client: httpx.AsyncClient, host: str, has_address: bool) -> dict[str, Any]:
    if not has_address:
        return {"state": "no_site", "detail": "No A or AAAA record"}
    attempts = [f"https://{host}/", f"http://{host}/"]
    if not host.startswith("www."):
        attempts.append(f"https://www.{host}/")
    last: dict[str, Any] = {}
    for url in attempts:
        result = await fetch_page(client, url)
        if result.get("ok"):
            status = int(result["status"])
            state = "protected" if result["protected"] else "up" if status < 400 else "restricted" if status in {401, 403} else "error"
            return {"state": state, "requested": url, "final_url": result["url"], "status": status, "title": result.get("title"),
                    "server": result.get("server"), "ms": result.get("ms"), "redirects": len(result.get("redirects") or [])}
        last = result
    return {"state": "down", "requested": attempts[0], "detail": last.get("error")}


# ------------------------------------------------------------------ verdicts


def days_until(value: Any, at: datetime | None = None) -> int | None:
    if not value:
        return None
    try:
        when = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return None
    if when.tzinfo is None:
        when = when.replace(tzinfo=timezone.utc)
    return int((when - (at or now())).total_seconds() // 86400)


_RANK = {"ok": 0, "unknown": 1, "warning": 2, "critical": 3}


def worst(*levels: str) -> str:
    return max(levels or ("ok",), key=lambda level: _RANK.get(level, 0))


def recorded_certificate(pem: Any) -> dict[str, Any] | None:
    """Details of a certificate pasted into the record (public PEM), or None."""
    text = str(pem or "").strip()
    if "BEGIN CERTIFICATE" not in text:
        return None
    try:
        cert = x509.load_pem_x509_certificate(text.encode())
        der = cert.public_bytes(_DER)
    except Exception:  # noqa: BLE001 - an unreadable paste is just absent
        return None
    first = next((name for name in describe_certificate(der, "")["sans"] if not name.startswith("*.")), None)
    return {**describe_certificate(der, first or ""), "first_host": first}


def assess(tls: dict[str, Any] | None, registration: dict[str, Any] | None, web: dict[str, Any] | None,
           dns_changed_recently: bool = False, at: datetime | None = None, recorded_expiry: Any = None) -> tuple[str, list[dict[str, str]]]:
    """Overall status plus human findings, most severe first."""
    findings: list[dict[str, str]] = []

    def add(level: str, text: str) -> None:
        findings.append({"level": level, "text": text})

    if tls is not None:
        if not tls.get("reachable"):
            left = days_until(recorded_expiry, at)
            if left is None:
                add("unknown", tls.get("error") or "Certificate could not be checked")
            elif left < 0:
                # Only the stored copy can be checked; it is far likelier to be an outdated record than a live outage.
                add("warning", "Stored certificate expired")
            elif left <= CERT_CRIT_DAYS:
                add("critical", f"Stored certificate expires in {left} day{'s' if left != 1 else ''}")
            elif left <= CERT_WARN_DAYS:
                add("warning", f"Stored certificate expires in {left} days")
            else:
                add("ok", "Stored certificate only; not reachable live")
        else:
            left = days_until(tls.get("not_after"), at)
            if left is not None and left < 0:
                add("critical", f"Certificate expired {-left} day{'s' if left != -1 else ''} ago")
            elif left is not None and left <= CERT_CRIT_DAYS:
                add("critical", f"Certificate expires in {left} day{'s' if left != 1 else ''}")
            elif left is not None and left <= CERT_WARN_DAYS:
                add("warning", f"Certificate expires in {left} days")
            if tls.get("trusted") is False:
                add("warning", "Certificate not trusted")
            elif tls.get("hostname_match") is False:
                add("warning", "Certificate does not cover this host")
    if registration is not None:
        if registration.get("registered") is False:
            add("warning", "Domain is not registered")
        elif registration.get("verified"):
            left = days_until(registration.get("expires_at"), at)
            if left is not None and left < 0:
                add("critical", f"Registration expired {-left} days ago")
            elif left is not None and left <= REG_CRIT_DAYS:
                add("critical", f"Registration expires in {left} days")
            elif left is not None and left <= REG_WARN_DAYS:
                add("warning", f"Registration expires in {left} days")
    if web is not None:
        if web.get("state") == "down":
            add("warning", "Website down")
        elif web.get("state") == "error":
            add("warning", f"Website returned HTTP {web.get('status')}")
        elif web.get("state") in {"up", "restricted"} and str(web.get("final_url") or "").startswith("http://"):
            add("warning", "Website is served without HTTPS")
    if dns_changed_recently:
        add("ok", "DNS changed in the last 7 days")
    findings.sort(key=lambda item: -_RANK.get(item["level"], 0))
    levels = [item["level"] for item in findings if item["level"] != "ok"]
    status = worst(*levels) if levels else "ok"
    checked_anything = any(part is not None for part in (tls, registration, web))
    return (status if checked_anything else "unknown"), findings
