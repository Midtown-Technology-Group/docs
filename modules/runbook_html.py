"""Standalone, print-ready HTML for Bifrost Docs runbooks.

Pure functions only: the export job (functions/exports.py) reads the rows,
resolves ``bifrost-attachment:`` images into data URIs, and calls these to turn
each record into an HTML fragment and the fragments into one document.

The file is opened from disk, outside the app's sanitizer, so stored HTML is
reduced to an allowlist here: no scripts, styles, frames, forms, event handlers,
``javascript:`` URLs, or anything that would make a network request.
"""

from __future__ import annotations

import html
import json
import re
from datetime import datetime
from html.parser import HTMLParser
from typing import Any, Callable

ATTACHMENT_SCHEME = "bifrost-attachment:"
MASKED = "•" * 8

_ALLOWED_TAGS = frozenset({
    "a", "abbr", "aside", "b", "blockquote", "br", "caption", "code", "col", "colgroup", "dd", "del", "div", "dl", "dt",
    "em", "figcaption", "figure", "h1", "h2", "h3", "h4", "h5", "h6", "hr", "i", "img", "ins", "kbd", "li",
    "mark", "ol", "p", "pre", "q", "s", "samp", "small", "span", "strike", "strong", "sub", "sup", "table",
    "tbody", "td", "tfoot", "th", "thead", "tr", "u", "ul", "section", "article", "header", "footer",
})
_VOID_TAGS = frozenset({"br", "hr", "img", "col", "input", "meta", "link", "base", "source", "track", "wbr", "area", "embed", "param"})
# Dropped together with everything inside them.
_DROP_WITH_CONTENT = frozenset({
    "script", "style", "iframe", "object", "embed", "noscript", "template", "frame", "frameset", "applet",
    "svg", "math", "head", "title", "select", "textarea", "button", "audio", "video", "canvas", "map",
})
_CLASS_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
_NUMBER_RE = re.compile(r"^\d{1,4}$")
_IMAGE_DATA_RE = re.compile(r"^data:image/(png|jpe?g|gif|webp|bmp|svg\+xml);base64,[A-Za-z0-9+/=\s]+$", re.IGNORECASE)
_ATTACHMENT_RE = re.compile(r"bifrost-attachment:([A-Za-z0-9_.:-]+)")
_HTML_RE = re.compile(r"<[a-zA-Z][^>]*>")


def looks_like_html(value: str) -> bool:
    return bool(_HTML_RE.search(value or ""))


def attachment_ids(value: Any) -> list[str]:
    """Attachment row ids referenced by stored HTML, in order of first use."""
    seen: list[str] = []
    for match in _ATTACHMENT_RE.finditer(value if isinstance(value, str) else ""):
        if match.group(1) not in seen:
            seen.append(match.group(1))
    return seen


def esc(value: Any) -> str:
    return html.escape("" if value is None else str(value), quote=True)


def _safe_href(value: str, id_prefix: str) -> str | None:
    href = (value or "").strip()
    if href.startswith("#"):
        return f"#{id_prefix}{href[1:]}" if id_prefix and len(href) > 1 else None
    # Strip control characters and whitespace a browser would ignore before checking the scheme.
    compact = re.sub(r"[\x00-\x20]+", "", href).lower()
    if compact.startswith(("http://", "https://", "mailto:", "tel:")):
        return href
    return None


class _Sanitizer(HTMLParser):
    def __init__(self, images: dict[str, dict[str, str]], id_prefix: str) -> None:
        super().__init__(convert_charrefs=True)
        self.images = images
        self.id_prefix = id_prefix
        self.out: list[str] = []
        self.stack: list[str] = []
        self.skip_tag: str | None = None
        self.skip_depth = 0

    def _attrs(self, tag: str, attrs: list[tuple[str, str | None]]) -> list[tuple[str, str]]:
        kept: list[tuple[str, str]] = []
        for raw_name, raw_value in attrs:
            name = (raw_name or "").lower()
            value = raw_value or ""
            if name == "class":
                classes = " ".join(item for item in value.split() if _CLASS_RE.match(item))
                if classes:
                    kept.append(("class", classes))
            elif name in {"id", "name"} and self.id_prefix and tag != "img":
                if re.match(r"^[A-Za-z0-9_.:-]{1,80}$", value):
                    kept.append(("id", f"{self.id_prefix}{value}"))
            elif name == "title" or (name == "alt" and tag == "img"):
                kept.append((name, value[:300]))
            elif tag == "a" and name == "href":
                href = _safe_href(value, self.id_prefix)
                if href:
                    kept.append(("href", href))
            elif tag in {"td", "th"} and name in {"colspan", "rowspan"} and _NUMBER_RE.match(value):
                kept.append((name, value))
            elif tag == "th" and name == "scope" and value in {"row", "col", "rowgroup", "colgroup"}:
                kept.append((name, value))
            elif tag in {"col", "colgroup"} and name == "span" and _NUMBER_RE.match(value):
                kept.append((name, value))
            elif tag == "ol" and name == "start" and re.match(r"^-?\d{1,6}$", value):
                kept.append((name, value))
            elif tag == "ol" and name == "type" and value in {"1", "a", "A", "i", "I"}:
                kept.append((name, value))
            elif tag == "ol" and name == "reversed":
                kept.append((name, "reversed"))
            elif tag == "li" and name == "value" and re.match(r"^-?\d{1,6}$", value):
                kept.append((name, value))
            elif tag == "img" and name in {"width", "height"} and _NUMBER_RE.match(value):
                kept.append((name, value))
        return kept

    def _image(self, attrs: list[tuple[str, str | None]]) -> str:
        values = {(name or "").lower(): value or "" for name, value in attrs}
        source = next((values[key] for key in ("src", "data-src") if values.get(key, "").startswith(ATTACHMENT_SCHEME)), values.get("src", ""))
        alt = values.get("alt", "")
        kept = self._attrs("img", attrs)
        if source.startswith(ATTACHMENT_SCHEME):
            resolved = self.images.get(source[len(ATTACHMENT_SCHEME):]) or {"omitted": alt or "image", "reason": "unavailable"}
            if resolved.get("src"):
                return "<img" + "".join(f' {name}="{esc(value)}"' for name, value in [("src", resolved["src"]), *kept]) + ">"
            reason = "image omitted" if resolved.get("reason") == "limit" else "image unavailable"
            return f'<span class="image-omitted">[{reason}: {esc(resolved.get("omitted") or alt or "image")}]</span>'
        if _IMAGE_DATA_RE.match(source.strip()):
            return "<img" + "".join(f' {name}="{esc(value)}"' for name, value in [("src", source.strip()), *kept]) + ">"
        label = alt or "external image"
        return f'<span class="image-omitted">[image not embedded: {esc(label)}]</span>'

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        tag = tag.lower()
        if self.skip_tag is not None:
            if tag == self.skip_tag:
                self.skip_depth += 1
            return
        if tag in _DROP_WITH_CONTENT:
            if tag not in _VOID_TAGS:
                self.skip_tag, self.skip_depth = tag, 1
            return
        if tag not in _ALLOWED_TAGS:
            return
        if tag == "img":
            self.out.append(self._image(attrs))
            return
        kept = self._attrs(tag, attrs)
        self.out.append(f"<{tag}" + "".join(f' {name}="{esc(value)}"' for name, value in kept) + ">")
        if tag == "li" and dict(attrs).get("data-type") == "taskItem":
            # Offline runbooks never contain interactive inputs.
            self.out.append("☑ " if dict(attrs).get("data-checked") == "true" else "☐ ")
        if tag not in _VOID_TAGS:
            self.stack.append(tag)

    def handle_startendtag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        self.handle_starttag(tag, attrs)
        if tag.lower() not in _VOID_TAGS:
            self.handle_endtag(tag)

    def handle_endtag(self, tag: str) -> None:
        tag = tag.lower()
        if self.skip_tag is not None:
            if tag == self.skip_tag:
                self.skip_depth -= 1
                if self.skip_depth <= 0:
                    self.skip_tag = None
            return
        if tag not in self.stack:
            return
        while self.stack:
            open_tag = self.stack.pop()
            self.out.append(f"</{open_tag}>")
            if open_tag == tag:
                break

    def handle_data(self, data: str) -> None:
        if self.skip_tag is None:
            self.out.append(esc(data).replace("&#x27;", "'"))

    def result(self) -> str:
        self.close()
        while self.stack:
            self.out.append(f"</{self.stack.pop()}>")
        return "".join(self.out)


def sanitize_html(value: Any, images: dict[str, dict[str, str]] | None = None, id_prefix: str = "") -> str:
    """Allowlist-sanitize stored HTML; ``images`` maps attachment ids to {src} or {omitted, reason}."""
    parser = _Sanitizer(images or {}, id_prefix)
    parser.feed(value if isinstance(value, str) else "")
    return parser.result()


def rich_or_text(value: Any, images: dict[str, dict[str, str]] | None = None, id_prefix: str = "") -> str:
    text = value if isinstance(value, str) else ""
    if not text.strip():
        return ""
    if looks_like_html(text):
        return f'<div class="rich">{sanitize_html(text, images, id_prefix)}</div>'
    return f'<div class="plain">{esc(text.strip())}</div>'


# ---------------------------------------------------------------- values

_MONTHS = ("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")


def text(value: Any) -> str:
    if isinstance(value, bool):
        return "Yes" if value else "No"
    if isinstance(value, (int, float)):
        return str(value)
    return value.strip() if isinstance(value, str) else ""


def date_text(value: Any) -> str:
    raw = text(value)
    match = re.match(r"^(\d{4})-(\d{2})-(\d{2})", raw)
    if not match:
        return raw
    year, month, day = (int(part) for part in match.groups())
    if not 1 <= month <= 12:
        return raw
    return f"{_MONTHS[month - 1]} {day}, {year}"


def datetime_text(value: datetime) -> str:
    return f"{_MONTHS[value.month - 1]} {value.day}, {value.year} {value.strftime('%H:%M')} UTC"


def tag_labels(value: Any) -> str:
    references = value.get("values") if isinstance(value, dict) else value
    items = references if isinstance(references, list) else [references]
    labels: list[str] = []
    for item in items:
        if isinstance(item, (str, int, float)) and not isinstance(item, bool) and str(item).strip():
            labels.append(str(item).strip())
        elif isinstance(item, dict) and isinstance(item.get("name"), str) and item["name"].strip():
            labels.append(item["name"].strip())
    return ", ".join(labels)


Field = tuple[str, str, bool]  # label, value (text or safe HTML), is_html


def field(label: str, value: Any, kind: str = "text", images: dict[str, dict[str, str]] | None = None) -> list[Field]:
    if kind == "html":
        rendered = rich_or_text(value, images)
        return [(label, rendered, True)] if rendered else []
    shown = date_text(value) if kind == "date" else text(value)
    return [(label, shown, False)] if shown else []


def record_html(name: str, fields: list[Field], anchor: str = "") -> str:
    rows = []
    for label, value, is_html in fields:
        if label.startswith("\x00"):
            rows.append(f'<div class="field-group">{esc(label[1:])}</div>')
            continue
        css = ' class="wide"' if is_html else ""
        rows.append(f"<div{css}><dt>{esc(label)}</dt><dd>{value if is_html else esc(value)}</dd></div>")
    body = f'<dl class="fields">{"".join(rows)}</dl>' if rows else '<p class="empty">No details recorded.</p>'
    identifier = f' id="{esc(anchor)}"' if anchor else ""
    return f'<section class="record"{identifier}><h4>{esc(name)}</h4>{body}</section>'


def configuration_fields(data: dict[str, Any], images: dict[str, dict[str, str]] | None = None) -> list[Field]:
    ips = ", ".join(dict.fromkeys(value for value in (text(data.get("primary_ip")), text(data.get("ip_address"))) if value))
    return [
        *field("Hostname", data.get("hostname")), *field("Type", data.get("configuration_type_name")),
        *field("Status", data.get("configuration_status_name")), *field("Manufacturer", data.get("manufacturer_name")),
        *field("Model", data.get("model_name")), *field("Serial number", data.get("serial_number")),
        *field("Asset tag", data.get("asset_tag")), *field("IP address", ips), *field("MAC address", data.get("mac_address")),
        *field("Installed", data.get("installed_at"), "date"), *field("Purchased", data.get("purchased_at"), "date"),
        *field("Warranty expires", data.get("warranty_expires_at"), "date"), *field("Notes", data.get("notes"), "html", images),
    ]


def location_fields(data: dict[str, Any], images: dict[str, dict[str, str]] | None = None) -> list[Field]:
    city_line = ", ".join(value for value in (text(data.get("city")), text(data.get("region")), text(data.get("postal_code"))) if value)
    address = "\n".join(value for value in (text(data.get("address_1")), text(data.get("address_2")), city_line, text(data.get("country"))) if value)
    return [*field("Address", address), *field("Phone", data.get("phone")), *field("Notes", data.get("notes"), "html", images)]


def password_fields(data: dict[str, Any], folder_path: str = "") -> list[Field]:
    """Metadata only: whatever the row holds, no secret value is read or written."""
    result = [*field("Username", data.get("username")), *field("URL", data.get("url")), *field("Category", data.get("category_name")),
              *field("Folder", folder_path)]
    result.append(("Password", "Not set" if data.get("has_password") is False else f"{MASKED} (stored in Bifrost Docs)", False))
    if data.get("has_totp") is True:
        result.append(("One-time password", "Configured", False))
    return result


def domain_fields(data: dict[str, Any], images: dict[str, dict[str, str]] | None = None) -> list[Field]:
    return [*field("Registrar", data.get("registrar_name")), *field("Expires", data.get("expires_on"), "date"), *field("Notes", data.get("notes"), "html", images)]


def certificate_fields(data: dict[str, Any], images: dict[str, dict[str, str]] | None = None) -> list[Field]:
    return [
        *field("Host", data.get("host")), *field("Issued by", data.get("issued_by") or data.get("issuer_organization")),
        *field("Signature algorithm", data.get("signature_algorithm")), *field("Valid until", data.get("valid_until"), "date"),
        *field("Notes", data.get("notes"), "html", images),
    ]


# ---------------------------------------------------------------- custom assets (mirrors src/components/AssetFields.tsx)

_SAFE_ASSET_TYPES = frozenset({"text", "textbox", "richtext", "number", "date", "checkbox", "select", "header", "url", "tag", "upload", "relationship"})
_PROTECTED_ASSET_TYPES = frozenset({"password", "totp"})


def _raw_definition(raw: Any) -> dict[str, Any] | None:
    if not isinstance(raw, dict):
        return None
    attributes = raw.get("attributes")
    return attributes if isinstance(attributes, dict) else raw


def _raw_key(definition: dict[str, Any]) -> str:
    value = definition.get("key", definition.get("name-key", definition.get("name_key")))
    return value.strip() if isinstance(value, str) else ""


def _normalized_type(definition: dict[str, Any]) -> str:
    value = definition.get("type") if isinstance(definition.get("type"), str) else definition.get("kind") if isinstance(definition.get("kind"), str) else ""
    kind = re.sub(r"[ _-]+", "_", value.lower().strip())
    aliases = {"textarea": "textbox", "multiline": "textbox", "boolean": "checkbox", "bool": "checkbox", "dropdown": "select",
               "choice": "select", "percent": "number", "link": "url", "website": "url", "tags": "tag", "file": "upload",
               "attachment": "upload", "secret": "password", "credential": "password"}
    return aliases.get(kind, kind)


def asset_fields(raw_fields: Any) -> tuple[list[dict[str, str]], set[str]]:
    """Safe field definitions in order, plus trait keys that hold protected values."""
    if not isinstance(raw_fields, list):
        return [], set()
    fields: list[dict[str, str]] = []
    protected: set[str] = set()
    seen: set[str] = set()
    for index, raw in enumerate(raw_fields):
        definition = _raw_definition(raw)
        if definition is None:
            continue
        kind = _normalized_type(definition)
        key = _raw_key(definition)
        if kind in _PROTECTED_ASSET_TYPES:
            if key:
                protected.add(key)
            continue
        if kind not in _SAFE_ASSET_TYPES:
            continue
        key = key or (f"header_{index + 1}" if kind == "header" else "")
        if not key or key in seen:
            continue
        seen.add(key)
        name = definition.get("name").strip() if isinstance(definition.get("name"), str) and definition.get("name").strip() else key
        fields.append({"key": key, "name": name, "type": kind})
    return fields, protected


def _trait_value(kind: str, value: Any, images: dict[str, dict[str, str]] | None) -> tuple[str, bool]:
    if value is None or value == "" or value == "[REDACTED]":
        return "", False
    if kind == "relationship":
        return "Linked record", False
    if kind == "checkbox":
        return ("Yes" if value is True or value == "true" else "No"), False
    if kind in {"textbox", "richtext"} and isinstance(value, str):
        rendered = rich_or_text(value, images)
        return rendered, bool(rendered)
    if kind == "date":
        return date_text(value), False
    if isinstance(value, (dict, list)):
        labels = tag_labels(value)
        return (labels or json.dumps(value, ensure_ascii=False, sort_keys=True)[:500]), False
    return text(value), False


def asset_record_fields(traits: Any, raw_fields: Any, secret_fields: Any = None, images: dict[str, dict[str, str]] | None = None) -> list[Field]:
    values = traits if isinstance(traits, dict) else {}
    fields, protected = asset_fields(raw_fields)
    if isinstance(secret_fields, list):
        protected |= {str(item) for item in secret_fields if isinstance(item, str)}
    result: list[Field] = []
    pending_header = ""
    for definition in fields:
        if definition["type"] == "header":
            pending_header = definition["name"]
            continue
        if definition["type"] == "upload" or definition["key"] in protected:
            continue
        shown, is_html = _trait_value(definition["type"], values.get(definition["key"]), images)
        if not shown:
            continue
        if pending_header:
            result.append(("\x00" + pending_header, "", False))
            pending_header = ""
        result.append((definition["name"], shown, is_html))
    known = {definition["key"] for definition in fields}
    for key, value in values.items():
        if key in known or key in protected or re.search(r"pass(word)?|secret|totp|otp", str(key), re.IGNORECASE):
            continue
        shown, is_html = _trait_value("text", value, images)
        if shown:
            label = re.sub(r"[-_]+", " ", str(key)).strip()
            result.append((label[:1].upper() + label[1:], shown, is_html))
    return result


# ---------------------------------------------------------------- document

SECTION_LABELS = {
    "documents": "Documents", "configurations": "Configurations", "locations": "Locations",
    "passwords": "Passwords", "domains": "Domains", "ssl_certificates": "SSL certificates", "flexible_assets": "Assets",
}

CSS = """
:root { color-scheme: light; --ink: #1b1f24; --muted: #5b6470; --line: #d9dde3; --accent: #2457c5; --paper: #fff; --canvas: #eef0f3; }
* { box-sizing: border-box; }
html { -webkit-text-size-adjust: 100%; }
body { margin: 0; background: var(--canvas); color: var(--ink); font: 15px/1.55 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif; }
a { color: var(--accent); }
.toolbar { position: sticky; top: 0; z-index: 100; display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: 52px; padding: 8px 16px; background: #fff; border-bottom: 1px solid var(--line); box-shadow: 0 1px 6px rgba(15, 23, 42, .06); isolation: isolate; }
.toolbar span { min-width: 0; overflow: hidden; color: var(--muted); font-size: 13px; text-overflow: ellipsis; white-space: nowrap; }
.toolbar button { flex: none; -webkit-appearance: none; appearance: none; min-height: 36px; padding: 0 14px; border: 0; border-radius: 8px; background: var(--accent); color: #fff; font-family: inherit; font-size: 13px; font-weight: 600; line-height: 1; cursor: pointer; }
.toolbar button:hover { filter: brightness(1.08); }
main { max-width: 880px; margin: 24px auto 64px; padding: 0 16px; }
.sheet { margin: 0 0 24px; padding: 40px 48px; background: var(--paper); border: 1px solid var(--line); border-radius: 8px; }
.title-page { display: grid; align-content: center; gap: 10px; min-height: 420px; }
.kicker { margin: 0; color: var(--accent); font-size: 12px; font-weight: 700; letter-spacing: .08em; text-transform: uppercase; }
h1 { margin: 0; font-size: 34px; line-height: 1.15; overflow-wrap: anywhere; }
.meta { margin: 0; color: var(--muted); font-size: 13px; }
.title-page ul { margin: 8px 0; padding-left: 20px; }
.org-cover { padding-bottom: 18px; margin-bottom: 24px; border-bottom: 2px solid var(--ink); }
.toc h2, .kind > h2 { margin: 0 0 14px; padding-bottom: 6px; border-bottom: 1px solid var(--line); font-size: 22px; }
.toc ol { margin: 0; padding-left: 22px; }
.toc > ol > li { margin: 0 0 6px; font-weight: 600; }
.toc ol ol, .toc ul { margin: 2px 0 8px; font-size: 13px; font-weight: 400; }
.toc ul.folders { padding-left: 0; list-style: none; }
.toc ul.folders > li { margin: 6px 0 0; }
.toc ul.folders ol { margin: 2px 0 0; }
.toc a { color: inherit; text-decoration: none; }
.toc a:hover { text-decoration: underline; }
.toc .folder { color: var(--muted); font-size: 12px; font-weight: 600; letter-spacing: .03em; text-transform: uppercase; }
.notice { margin: 12px 0 0; color: var(--muted); font-size: 13px; }
.kind { margin-top: 32px; }
.group-title { margin: 22px 0 10px; font-size: 17px; }
.document { margin-top: 28px; padding-top: 22px; border-top: 1px solid var(--line); }
.kind > h2 + .document { margin-top: 8px; padding-top: 0; border-top: 0; }
.doc-path { margin: 0 0 2px; color: var(--muted); font-size: 12px; font-weight: 600; letter-spacing: .04em; text-transform: uppercase; }
.document > h3 { margin: 0; font-size: 24px; line-height: 1.25; overflow-wrap: anywhere; }
.doc-meta { margin: 4px 0 16px; color: var(--muted); font-size: 12px; }
.rich, .plain { overflow-wrap: anywhere; }
.plain { white-space: pre-wrap; }
.rich aside { border-left: 4px solid #537499; background: #f2f6fb; padding: 8px 12px; }
.rich h1 { font-size: 22px; } .rich h2 { font-size: 19px; } .rich h3 { font-size: 17px; } .rich h4, .rich h5, .rich h6 { font-size: 15px; }
.rich h1, .rich h2, .rich h3, .rich h4, .rich h5, .rich h6 { margin: 1.2em 0 .4em; line-height: 1.3; }
.rich p { margin: 0 0 .75em; }
.rich img { display: block; max-width: 100%; height: auto; margin: 8px 0; }
.rich table { width: 100%; margin: 10px 0; border-collapse: collapse; font-size: 13px; }
.rich th, .rich td { padding: 5px 8px; border: 1px solid var(--line); text-align: left; vertical-align: top; }
.rich th { background: #f4f6f8; }
.rich pre { padding: 10px 12px; overflow-x: auto; background: #f4f6f8; border-radius: 6px; white-space: pre-wrap; font-size: 12.5px; }
.rich code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: .92em; }
.rich blockquote { margin: 10px 0; padding: 2px 14px; border-left: 3px solid var(--line); color: var(--muted); }
.rich ol.docs-steps { padding-left: 0; list-style: none; counter-reset: step; }
.rich ol.docs-steps > li { position: relative; margin: 0 0 12px; padding-left: 38px; counter-increment: step; }
.rich ol.docs-steps > li::before { content: counter(step); position: absolute; left: 0; top: 0; width: 26px; height: 26px; border-radius: 50%; background: var(--accent); color: #fff; font-size: 13px; font-weight: 700; line-height: 26px; text-align: center; }
.image-omitted { display: inline-block; margin: 4px 0; padding: 3px 8px; border: 1px dashed var(--line); border-radius: 4px; color: var(--muted); font-size: 12px; }
.records { display: grid; gap: 12px; }
.record { padding: 12px 14px; border: 1px solid var(--line); border-radius: 6px; }
.record h4 { margin: 0 0 8px; font-size: 15px; overflow-wrap: anywhere; }
.fields { display: grid; gap: 3px; margin: 0; }
.fields > div { display: grid; grid-template-columns: minmax(120px, 30%) minmax(0, 1fr); gap: 12px; font-size: 13px; }
.fields dt { color: var(--muted); }
.fields dd { margin: 0; white-space: pre-line; overflow-wrap: anywhere; }
.fields .wide dd { white-space: normal; }
.fields .field-group { display: block; margin-top: 8px; padding-bottom: 2px; border-bottom: 1px solid var(--line); color: var(--muted); font-size: 12px; font-weight: 700; letter-spacing: .04em; text-transform: uppercase; }
.empty { margin: 0; color: var(--muted); font-size: 13px; }
@media (max-width: 640px) { .sheet { padding: 24px 18px; } .fields > div { grid-template-columns: minmax(0, 1fr); gap: 0; } h1 { font-size: 28px; } }
@page { margin: 16mm 14mm 18mm; }
@media print {
  html, body { background: #fff !important; color: #000; }
  body { font-size: 11pt; }
  .toolbar { display: none !important; }
  main { max-width: none; margin: 0; padding: 0; }
  .sheet { margin: 0; padding: 0; border: 0; border-radius: 0; }
  .title-page { min-height: 0; padding-top: 30vh; break-after: page; }
  .org { break-before: page; }
  .org-cover { margin-top: 0; }
  .toc { break-after: page; }
  .kind { margin-top: 0; break-before: page; }
  .document { margin-top: 0; padding-top: 0; border-top: 0; break-before: page; }
  .kind > h2 + .document { break-before: auto; }
  h1, h2, h3, h4, .doc-path, .group-title { break-after: avoid; }
  .record, img, figure, tr, pre, blockquote, .image-omitted { break-inside: avoid; }
  thead { display: table-header-group; }
  tfoot { display: table-footer-group; }
  .rich pre { overflow: visible; }
  a { color: inherit; text-decoration: none; }
  .rich th, .rich ol.docs-steps > li::before { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
}
"""


def anchor(*parts: Any) -> str:
    return "rb-" + "-".join(re.sub(r"[^A-Za-z0-9_-]", "_", str(part)) for part in parts)


def document_html(entry: dict[str, Any]) -> str:
    """One document article; ``entry`` carries the pre-sanitized body."""
    path = f'<p class="doc-path">{esc(entry.get("folder") or "Unfiled")}</p>'
    updated = date_text(entry.get("updated"))
    details = [f"Updated {esc(updated)}"] if updated else []
    for field, label in (("version_label", "Version"), ("owner", "Owner"), ("last_reviewed_at", "Last reviewed"), ("next_review_at", "Next review")):
        if entry.get(field):
            details.append(f"{label} {esc(entry[field])}")
    meta = f'<p class="doc-meta">{" · ".join(details)}</p>' if details else ""
    body = entry.get("body") or '<p class="empty">This document has no content.</p>'
    return f'<article class="document" id="{esc(entry["anchor"])}">{path}<h3>{esc(entry.get("name"))}</h3>{meta}{body}</article>'


def _toc(org: dict[str, Any], sections: list[tuple[str, list[dict[str, Any]]]], unavailable: list[str]) -> str:
    items = []
    for kind, entries in sections:
        label = f"{SECTION_LABELS.get(kind, kind)} ({len(entries)})"
        children = ""
        if kind == "documents":
            folders: list[tuple[str, list[str]]] = []
            for entry in entries:
                folder = entry.get("folder", "")
                if not folders or folders[-1][0] != folder:
                    folders.append((folder, []))
                folders[-1][1].append(f'<li><a href="#{esc(entry["anchor"])}">{esc(entry.get("name"))}</a></li>')
            children = "<ul class=\"folders\">" + "".join(
                f'<li><span class="folder">{esc(folder or "Unfiled")}</span><ol>{"".join(links)}</ol></li>' for folder, links in folders) + "</ul>"
        elif kind == "flexible_assets":
            groups: dict[str, int] = {}
            for entry in entries:
                groups[entry.get("group") or ""] = groups.get(entry.get("group") or "", 0) + 1
            children = "<ol>" + "".join(
                f'<li><a href="#{esc(anchor(org["id"], kind, group))}">{esc(group)} ({count})</a></li>' for group, count in groups.items()) + "</ol>"
        items.append(f'<li><a href="#{esc(anchor(org["id"], kind))}">{esc(label)}</a>{children}</li>')
    body = f'<ol>{"".join(items)}</ol>' if items else '<p class="empty">No records were found for the selected content.</p>'
    note = ""
    if unavailable:
        note = f'<p class="notice">Not available in this installation: {esc(", ".join(SECTION_LABELS.get(kind, kind) for kind in unavailable))}.</p>'
    return f'<nav class="toc" aria-label="{esc(org["name"])} contents"><h2>Contents</h2>{body}{note}</nav>'


def organization_html(org: dict[str, Any], sections: list[tuple[str, list[dict[str, Any]]]], unavailable: list[str], generated: str) -> str:
    """``sections`` is [(kind, sorted entries)]; entries carry ``html`` (records) or document fields."""
    shown = [(kind, entries) for kind, entries in sections if entries]
    parts = [
        f'<section class="sheet org" id="{esc(anchor(org["id"]))}">',
        f'<header class="org-cover"><p class="kicker">Organization runbook</p><h1>{esc(org["name"])}</h1><p class="meta">Generated {esc(generated)}</p></header>',
        _toc(org, shown, unavailable),
    ]
    for kind, entries in shown:
        parts.append(f'<section class="kind" id="{esc(anchor(org["id"], kind))}"><h2>{esc(SECTION_LABELS.get(kind, kind))}</h2>')
        if kind == "documents":
            parts.extend(document_html(entry) for entry in entries)
        else:
            group = None
            open_records = False
            for entry in entries:
                if entry.get("group", "") != group:
                    if open_records:
                        parts.append("</div>")
                    group = entry.get("group", "")
                    if kind == "flexible_assets":
                        parts.append(f'<h3 class="group-title" id="{esc(anchor(org["id"], kind, group))}">{esc(group)}</h3>')
                    parts.append('<div class="records">')
                    open_records = True
                parts.append(entry["html"])
            if open_records:
                parts.append("</div>")
        parts.append("</section>")
    parts.append("</section>")
    return "".join(parts)


def document_shell(title: str, title_page: str, body_parts: list[str]) -> str:
    return "".join([
        "<!doctype html>\n<html lang=\"en\"><head><meta charset=\"utf-8\">",
        "<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">",
        "<meta name=\"color-scheme\" content=\"light\">",
        "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'\">",
        f"<title>{esc(title)}</title><style>{CSS}</style></head><body>",
        f'<div class="toolbar" role="toolbar" aria-label="Runbook actions"><span>{esc(title)}</span>',
        '<button type="button" onclick="window.print()">Print / Save as PDF</button></div>',
        "<main>", title_page, *body_parts, "</main></body></html>",
    ])


def title_page_html(organizations: list[str], generated: str, requested_by: str, notices: list[str]) -> str:
    names = "".join(f"<li>{esc(name)}</li>" for name in organizations)
    by = f'<p class="meta">Requested by {esc(requested_by)}</p>' if requested_by else ""
    extra = "".join(f'<p class="notice">{esc(notice)}</p>' for notice in notices)
    return (
        '<section class="sheet title-page"><p class="kicker">Bifrost Docs</p><h1>IT documentation runbook</h1>'
        f"<ul>{names}</ul><p class=\"meta\">Generated {esc(generated)}</p>{by}"
        '<p class="notice">Password values are never included in runbooks; only their metadata is listed.</p>'
        f"{extra}</section>"
    )


def build_record_entry(kind: str, row_id: str, data: dict[str, Any], org: dict[str, Any], *, group: str = "",
                       fields_builder: Callable[[], list[Field]]) -> dict[str, Any]:
    name = text(data.get("name")) or f"Untitled {SECTION_LABELS.get(kind, kind).lower().rstrip('s')}"
    return {"sort": [group.casefold(), name.casefold(), row_id], "group": group, "name": name,
            "html": record_html(name, fields_builder(), anchor(org["id"], kind, row_id))}
