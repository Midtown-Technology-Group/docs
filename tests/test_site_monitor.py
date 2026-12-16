import asyncio
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from typing import Any

import pytest
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import NameOID

from functions import site_monitor as sm
from modules import dash_tiles, docs_access
from modules import site_checks as sc

from test_exports import FakeTables, _caller

NOW = datetime(2026, 12, 1, 12, 0, tzinfo=timezone.utc)


def _cert(names, not_after, issuer="Let's Encrypt"):
    key = ec.generate_private_key(ec.SECP256R1())
    builder = (x509.CertificateBuilder()
               .subject_name(x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, names[0])]))
               .issuer_name(x509.Name([x509.NameAttribute(NameOID.ORGANIZATION_NAME, issuer), x509.NameAttribute(NameOID.COMMON_NAME, "R11")]))
               .public_key(key.public_key()).serial_number(0xABC)
               .not_valid_before(not_after - timedelta(days=90)).not_valid_after(not_after)
               .add_extension(x509.SubjectAlternativeName([x509.DNSName(name) for name in names]), critical=False))
    return builder.sign(key, hashes.SHA256()).public_bytes(serialization.Encoding.DER)


# ------------------------------------------------------------------ pure checks


def test_hosts_are_normalized_and_validated():
    assert sc.normalize_host("Example.COM") == ("example.com", 443)
    assert sc.normalize_host("https://mail.example.com:8443/owa") == ("mail.example.com", 8443)
    assert sc.normalize_host("*.example.com") == ("example.com", 443)
    assert sc.normalize_host("203.0.113.9") == ("203.0.113.9", 443)
    for bad in ("", "not a host", "localhost", "exa mple.com", None):
        assert sc.normalize_host(bad) is None


def test_only_public_addresses_are_contacted():
    assert sc.is_public_ip("93.184.216.34") and sc.is_public_ip("2606:2800:220:1::1")
    for private in ("10.0.0.5", "192.168.1.1", "127.0.0.1", "169.254.169.254", "::1", "fd00::1", "100.64.0.1", "::ffff:10.0.0.1", "0.0.0.0"):
        assert not sc.is_public_ip(private), private
    addresses, problem = asyncio.run(sc.resolve_public("10.1.2.3"))
    assert addresses == ["10.1.2.3"] and "private" in (problem or "")


def test_private_hosts_are_never_probed(monkeypatch):
    def boom(*_args, **_kwargs):
        raise AssertionError("must not connect")
    monkeypatch.setattr(sc, "_handshake", boom)
    result = asyncio.run(sc.check_tls("169.254.169.254"))
    assert result["reachable"] is False and "not reachable from Bifrost" in result["error"]


def test_certificate_details_and_hostname_matching():
    der = _cert(["www.example.com", "*.shop.example.com"], NOW + timedelta(days=20))
    details = sc.describe_certificate(der, "a.shop.example.com")
    assert details["issuer"] == "Let's Encrypt" and details["issuer_cn"] == "R11"
    assert details["sans"] == ["www.example.com", "*.shop.example.com"] and details["hostname_match"] is True
    assert details["not_after"].startswith("2026-12-21")
    assert sc.describe_certificate(der, "example.com")["hostname_match"] is False
    assert not sc.host_matches("a.b.shop.example.com", ["*.shop.example.com"])


def test_rdap_bootstrap_and_response_parsing():
    services = sc.rdap_services({"services": [[["com", "net"], ["http://rdap.verisign.com/com/v1/", "https://rdap.verisign.com/com/v1/"]], [["io"], ["https://rdap.nic.io"]]]})
    assert services == {"com": "https://rdap.verisign.com/com/v1/", "net": "https://rdap.verisign.com/com/v1/", "io": "https://rdap.nic.io/"}
    parsed = sc.parse_rdap({
        "events": [{"eventAction": "registration", "eventDate": "2001-01-01T00:00:00Z"}, {"eventAction": "expiration", "eventDate": "2027-08-13T04:00:00Z"}],
        "entities": [{"roles": ["registrar"], "vcardArray": ["vcard", [["version", {}, "text", "4.0"], ["fn", {}, "text", "Cloudflare, Inc."]]]}],
        "nameservers": [{"ldhName": "NS2.Example.NET."}, {"ldhName": "ns1.example.net"}],
        "status": ["client transfer prohibited"],
    })
    assert parsed["expires_at"] == "2027-08-13T04:00:00Z" and parsed["registrar"] == "Cloudflare, Inc."
    assert parsed["nameservers"] == ["ns1.example.net", "ns2.example.net"]


def test_registration_lookup_goes_to_the_registry():
    seen = []

    class Client:
        async def get(self, url, headers=None):
            seen.append(url)
            return SimpleNamespace(status_code=200, json=lambda: {"events": [{"eventAction": "expiration", "eventDate": "2027-01-01T00:00:00Z"}]})

    client: Any = Client()
    result = asyncio.run(sc.check_registration(client, {"com": "https://rdap.verisign.com/com/v1/"}, "example.com"))
    assert seen == ["https://rdap.verisign.com/com/v1/domain/example.com"] and result["expires_at"].startswith("2027")
    missing = asyncio.run(sc.check_registration(client, {}, "example.zz"))
    assert missing["verified"] is False and "RDAP" in missing["error"]


def test_dns_diff_ignores_derived_spf():
    before = {"A": ["1.1.1.1"], "MX": ["10 mx.old.com"], "TXT": ["v=spf1 -all"], "SPF": ["v=spf1 -all"]}
    after = {"A": ["1.1.1.1"], "MX": ["10 mx.new.com"], "TXT": ["v=spf1 include:x -all"], "SPF": ["v=spf1 include:x -all"]}
    changes = sc.diff_dns(before, after)
    assert [change["record_type"] for change in changes] == ["MX", "TXT"]
    assert changes[0] == {"record_type": "MX", "added": ["10 mx.new.com"], "removed": ["10 mx.old.com"]}
    assert sc.diff_dns(None, after) == []


def test_rotating_addresses_in_one_network_are_not_changes():
    before = {"A": ["16.15.238.110", "16.15.244.113"], "AAAA": ["2600:1f18:1::1"]}
    after = {"A": ["16.15.213.51", "16.15.230.121"], "AAAA": ["2600:1f18:9::7"]}
    assert sc.diff_dns(before, after) == [] and sc.dns_fingerprint(before) == sc.dns_fingerprint(after)
    moved = {"A": ["93.184.216.34"], "AAAA": ["2600:1f18:1::1"]}
    assert sc.diff_dns(before, moved) == [{"record_type": "A", "added": ["93.184.216.34"], "removed": ["16.15.238.110", "16.15.244.113"]}]
    assert sc.dns_fingerprint(before).startswith(sc.FINGERPRINT_VERSION)
    pool_a = {"A": ["16.15.1.1", "52.217.2.2", "3.5.3.3", "54.231.4.4"]}
    pool_b = {"A": ["16.15.9.9", "52.216.8.8", "3.5.7.7", "18.34.6.6", "54.231.5.5"]}
    assert sc.diff_dns(pool_a, pool_b) == []
    assert sc.diff_dns(pool_a, {"A": ["93.184.216.34"]})[0]["record_type"] == "A"


def test_page_title_and_bot_protection():
    assert sc.page_title(b"<html><head><TITLE>\n Acme &amp; Co \n</TITLE>") == "Acme & Co"
    assert sc.page_title(b"<html>no title") is None
    import httpx
    assert sc.looks_protected(403, httpx.Headers({"cf-mitigated": "challenge"}), None)
    assert sc.looks_protected(503, httpx.Headers({}), "Just a moment...")
    assert not sc.looks_protected(200, httpx.Headers({}), "Just a moment...")


def test_assessment_levels():
    tls = {"reachable": True, "trusted": True, "hostname_match": True, "not_after": (NOW + timedelta(days=5)).isoformat()}
    status, findings = sc.assess(tls, None, {"state": "up"}, at=NOW)
    assert status == "critical" and findings[0]["text"] == "Certificate expires in 5 days"
    tls["not_after"] = (NOW + timedelta(days=20)).isoformat()
    assert sc.assess(tls, None, None, at=NOW)[0] == "warning"
    tls["not_after"] = (NOW + timedelta(days=200)).isoformat()
    registration = {"verified": True, "registered": True, "expires_at": (NOW + timedelta(days=10)).isoformat()}
    status, findings = sc.assess(tls, registration, {"state": "up"}, dns_changed_recently=True, at=NOW)
    assert status == "critical" and findings[0]["text"] == "Registration expires in 10 days" and findings[-1]["text"].startswith("DNS changed")
    assert sc.assess(tls, None, {"state": "up"}, dns_changed_recently=True, at=NOW)[0] == "ok"
    assert sc.assess({"reachable": True, "trusted": False, "trust_error": "self-signed", "not_after": tls["not_after"]}, None, None, at=NOW)[0] == "warning"
    assert sc.assess({"reachable": False, "error": "x resolves to a private address"}, None, None, at=NOW)[0] == "unknown"
    assert sc.assess(None, None, None, at=NOW)[0] == "unknown"
    assert sc.assess(None, None, {"state": "protected"}, at=NOW)[0] == "ok"
    assert sc.assess(None, None, {"state": "up", "final_url": "http://example.com/"}, at=NOW)[1][0]["text"] == "Website is served without HTTPS"


def test_certificate_follows_the_site_to_where_it_lands(env, monkeypatch):
    seen = []

    async def tls(host, port=443):
        seen.append(host)
        if host == "example.com":
            return {"reachable": False, "error": "No TLS on example.com:443 (ConnectionRefusedError)"}
        return {"reachable": True, "trusted": True, "hostname_match": True, "issuer": "Let's Encrypt", "not_after": (NOW + timedelta(days=90)).isoformat()}

    async def web(client, host, has_address):
        return {"state": "up", "status": 200, "final_url": f"https://www.{host}/"}
    monkeypatch.setattr(sc, "check_tls", tls)
    monkeypatch.setattr(sc, "check_web", web)
    asyncio.run(sm.docs_site_check_now("domains", "d-1"))
    row = env.tables.rows["docs-site-checks"]["d-1"]
    assert seen == ["example.com", "www.example.com"] and row["status"] == "ok" and row["cert_issuer"] == "Let's Encrypt"


# ------------------------------------------------------------------ workflows


@pytest.fixture
def env(monkeypatch):
    store = FakeTables({
        "docs-domains": {
            "d-1": {"organization_id": "org-a", "name": "example.com", "restricted": False},
            "d-2": {"organization_id": "org-a", "name": "secret.example", "restricted": True},
            "d-old": {"organization_id": "org-a", "name": "gone.com", "archived": True},
        },
        "docs-ssl-certificates": {"c-1": {"organization_id": "org-a", "name": "Mail", "host": "mail.example.com:8443", "restricted": False}},
        "docs-site-checks": {"stale": {"organization_id": "org-a", "type_key": "domains", "target_id": "deleted"}},
    })
    monkeypatch.setattr(sm, "tables", store)
    monkeypatch.setattr(dash_tiles, "tables", store)
    monkeypatch.setattr(sc, "now", lambda: NOW)
    calls = {"tls": [], "registration": [], "web": []}
    state = {"mx": "10 mx.one.com", "cert_days": 200, "reg_days": 400}

    async def tls(host, port=443):
        calls["tls"].append((host, port))
        return {"reachable": True, "trusted": True, "hostname_match": True, "issuer": "Let's Encrypt", "not_after": (NOW + timedelta(days=state["cert_days"])).isoformat()}

    async def registration(client, services, domain):
        calls["registration"].append(domain)
        return {"verified": True, "registered": True, "registrar": "Cloudflare", "nameservers": ["ns1.cf.com"], "expires_at": (NOW + timedelta(days=state["reg_days"])).isoformat()}

    async def web(client, host, has_address):
        calls["web"].append(host)
        return {"state": "up", "status": 200, "title": "Example", "final_url": f"https://{host}/"}

    async def snapshot(domain, resolver=None):
        records = {"A": ["93.184.216.34"], "MX": [state["mx"]], "TXT": []}
        return {"records": records, "errors": [], "fingerprint": sc.dns_fingerprint(records)}

    async def bootstrap(client):
        return {"com": "https://rdap.verisign.com/com/v1/"}

    monkeypatch.setattr(sc, "check_tls", tls)
    monkeypatch.setattr(sc, "check_registration", registration)
    monkeypatch.setattr(sc, "check_web", web)
    monkeypatch.setattr(sc, "dns_snapshot", snapshot)
    monkeypatch.setattr(sm, "_bootstrap", bootstrap)
    _caller(monkeypatch, org="provider", provider=True)
    monkeypatch.setattr(sm, "context", SimpleNamespace(org_id="provider"))
    return SimpleNamespace(tables=store, calls=calls, state=state)


def test_daily_run_checks_every_live_record_and_builds_a_tile(env):
    result = asyncio.run(sm.docs_site_checks_run())
    assert result["checked"] == 3 and result["failed"] == 0 and result["removed"] == 1
    checks = env.tables.rows["docs-site-checks"]
    assert set(checks) == {"d-1", "d-2", "c-1"}
    assert checks["d-1"]["status"] == "ok" and checks["d-1"]["registrar"] == "Cloudflare" and checks["d-1"]["web_title"] == "Example"
    assert checks["d-2"]["restricted"] is True
    assert checks["c-1"]["host"] == "mail.example.com" and checks["c-1"]["port"] == 8443 and "registration" not in checks["c-1"]
    assert ("mail.example.com", 8443) in env.calls["tls"]
    tile = env.tables.rows["docs-dash-tiles"][sm.tile_id("org-a", sm.TILE_SOURCE)]
    assert tile["status"] == "ok" and tile["value"] == "All healthy" and tile["restricted"] is False
    assert tile["detail"] == "2 domains · 1 certificate" and tile["link"] == "/org/org-a/domains"


def test_dns_changes_are_recorded_and_registration_is_not_refetched_daily(env):
    asyncio.run(sm.docs_site_checks_run())
    assert sorted(env.calls["registration"]) == ["example.com", "secret.example"]
    env.state["mx"] = "10 mx.two.com"
    asyncio.run(sm.docs_site_checks_run())
    assert sorted(env.calls["registration"]) == ["example.com", "secret.example"]  # fresh for 7 days
    changes = [row for row in env.tables.rows["docs-dns-changes"].values() if row["domain_id"] == "d-1"]
    assert changes and changes[0]["changes"] == [{"record_type": "MX", "added": ["10 mx.two.com"], "removed": ["10 mx.one.com"]}]
    check = env.tables.rows["docs-site-checks"]["d-1"]
    assert check["dns_changed_at"] == NOW.isoformat() and check["status"] == "ok"
    assert "DNS changed on 2" in env.tables.rows["docs-dash-tiles"][sm.tile_id("org-a", sm.TILE_SOURCE)]["detail"]


def test_tile_names_only_unrestricted_problems(env):
    env.state["cert_days"] = 3
    asyncio.run(sm.docs_site_checks_run())
    tile = env.tables.rows["docs-dash-tiles"][sm.tile_id("org-a", sm.TILE_SOURCE)]
    assert tile["status"] == "critical" and tile["value"] == "3 need attention"
    assert "secret.example" not in tile["message"]
    env.tables.rows["docs-domains"]["d-1"]["archived"] = True
    env.tables.rows["docs-ssl-certificates"]["c-1"]["archived"] = True
    asyncio.run(sm.docs_site_checks_run())
    tile = env.tables.rows["docs-dash-tiles"][sm.tile_id("org-a", sm.TILE_SOURCE)]
    assert tile["value"] == "1 needs attention" and tile["message"] == "Open the list for details"


def test_check_now_respects_access(env, monkeypatch):
    result = asyncio.run(sm.docs_site_check_now("domains", "d-1"))
    assert result["status"] == "ok" and env.tables.rows["docs-site-checks"]["d-1"]["target_name"] == "example.com"
    assert env.calls["registration"] == ["example.com"]
    with pytest.raises(sm.UserError):
        asyncio.run(sm.docs_site_check_now("passwords", "d-1"))
    _caller(monkeypatch, org="org-b", provider=False)
    monkeypatch.setattr(sm, "context", SimpleNamespace(org_id="org-b"))
    with pytest.raises(sm.UserError, match="not found"):
        asyncio.run(sm.docs_site_check_now("domains", "d-1"))


def test_restricted_records_need_an_administrator_to_check(env, monkeypatch):
    async def not_admin():
        return False
    monkeypatch.setattr(docs_access, "caller_is_docs_admin", not_admin)
    with pytest.raises(sm.UserError):
        asyncio.run(sm.docs_site_check_now("domains", "d-2"))


def test_subdomains_are_looked_up_at_their_registered_parent():
    asked = []

    class Client:
        async def get(self, url, headers=None):
            asked.append(url.rsplit("/", 1)[-1])
            found = url.endswith("/example.com")
            return SimpleNamespace(status_code=200 if found else 404, json=lambda: {"events": []})

    client: Any = Client()
    result = asyncio.run(sc.check_registration(client, {"com": "https://r.example/"}, "portal.example.com"))
    assert asked == ["portal.example.com", "example.com"] and result["registered"] is True and result["registered_domain"] == "example.com"
    asked.clear()
    lapsed = asyncio.run(sc.check_registration(client, {"com": "https://r.example/"}, "lapsed.com"))
    assert asked == ["lapsed.com"] and lapsed["registered"] is False
    assert sc.assess(None, lapsed, None, at=NOW)[0] == "warning"


def test_unreachable_certificates_fall_back_to_the_recorded_certificate(env):
    pem = x509.load_der_x509_certificate(_cert(["fw.example.com"], NOW + timedelta(days=4))).public_bytes(serialization.Encoding.PEM).decode()
    env.tables.rows["docs-ssl-certificates"]["c-2"] = {"organization_id": "org-a", "name": "Firewall", "certificate": pem, "restricted": False}

    async def unreachable(host, port=443):
        return {"reachable": False, "error": f"{host} resolves to a private or reserved address (not reachable from Bifrost)"}
    import modules.site_checks as checks
    original = checks.check_tls
    checks.check_tls = unreachable
    try:
        asyncio.run(sm.docs_site_checks_run())
    finally:
        checks.check_tls = original
    row = env.tables.rows["docs-site-checks"]["c-2"]
    assert row["host"] == "fw.example.com" and row["cert_live"] is False
    assert row["status"] == "critical" and row["summary"] == "Stored certificate expires in 4 days"


def test_no_hostname_and_no_pem_stays_unknown_but_uses_recorded_date(env):
    env.tables.rows["docs-ssl-certificates"]["c-3"] = {"organization_id": "org-a", "name": "Old VPN cert", "valid_until": (NOW + timedelta(days=300)).isoformat()}
    asyncio.run(sm.docs_site_checks_run())
    row = env.tables.rows["docs-site-checks"]["c-3"]
    assert row["host"] is None and row["status"] == "ok" and row["summary"] == "Healthy"


def test_customer_admin_runs_only_their_own_organization(env, monkeypatch):
    env.tables.rows["docs-domains"]["d-other"] = {"organization_id": "org-b", "name": "other.example", "restricted": False}
    _caller(monkeypatch, org="org-b", provider=False)
    monkeypatch.setattr(sm, "context", docs_access.context)

    async def admin():
        return True
    monkeypatch.setattr(docs_access, "caller_is_docs_admin", admin)
    with pytest.raises(sm.UserError):
        asyncio.run(sm.docs_site_checks_run("org-a"))
    result = asyncio.run(sm.docs_site_checks_run())
    assert result["checked"] == 1
    assert set(env.tables.rows["docs-site-checks"]) >= {"d-other"} and "d-1" not in env.tables.rows["docs-site-checks"]

    async def not_admin():
        return False
    monkeypatch.setattr(docs_access, "caller_is_docs_admin", not_admin)
    with pytest.raises(sm.UserError):
        asyncio.run(sm.docs_site_checks_run())
