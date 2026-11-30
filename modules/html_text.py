"""Pure conversion of stored document HTML into clean, indexable light Markdown.

Knowledge indexing should embed what a reader sees, not markup.  This module keeps
the structure that helps retrieval (headings, list items, table rows, link text)
and drops styling, attributes, and scripts.  Inline images become text: a
described ``bifrost-attachment:`` image becomes ``[Screenshot: ...]`` and every
other image becomes a neutral placeholder that keeps its alt text when present.

It never performs I/O, so search re-validation can run it on every hit.
"""

from __future__ import annotations

import re
from collections.abc import Mapping
from html.parser import HTMLParser

ATTACHMENT_SCHEME = "bifrost-attachment:"
_ATTACHMENT_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")
_TAG_LIKE = re.compile(r"<\s*/?\s*[A-Za-z!][^>]*>")
_MAX_ALT_CHARS = 200
_MAX_DESCRIPTION_CHARS = 2_000

_SKIP_CONTENT = frozenset({"script", "style", "head", "title", "noscript", "template", "svg", "math", "iframe", "object"})
_BLOCK = frozenset(
    {
        "address", "article", "aside", "blockquote", "body", "caption", "dd", "details", "dir",
        "div", "dl", "dt", "fieldset", "figcaption", "figure", "footer", "form", "header",
        "hgroup", "html", "main", "nav", "p", "section", "summary", "table", "tbody", "tfoot",
        "thead",
    }
)
_ROW_TAGS = frozenset({"td", "th", "tr"})
_PARAGRAPH_BREAK = frozenset({"p", "blockquote", "table", "figure"})
_HEADINGS = {f"h{level}": level for level in range(1, 7)}
_VOID = frozenset({"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"})


def attachment_id_from_src(value: str | None) -> str | None:
    """Return the attachment row ID of a ``bifrost-attachment:`` reference."""
    text = str(value or "").strip()
    if not text.startswith(ATTACHMENT_SCHEME):
        return None
    candidate = text[len(ATTACHMENT_SCHEME):]
    return candidate if _ATTACHMENT_ID.match(candidate) else None


def _collapse(value: str) -> str:
    return re.sub(r"\s+", " ", value or "").strip()


def safe_inline_text(value: str, limit: int) -> str:
    """Collapse a model- or author-supplied phrase into one bounded, bracket-safe line."""
    text = _collapse(value).replace("[", "(").replace("]", ")")
    if len(text) > limit:
        text = text[: limit - 1].rstrip() + "…"
    return text


class _Converter(HTMLParser):
    def __init__(self, descriptions: Mapping[str, str]) -> None:
        super().__init__(convert_charrefs=True)
        self._descriptions = descriptions
        self._lines: list[str] = []
        self._current: list[str] = []
        self._prefix = ""
        self._skip_depth = 0
        self._pre_depth = 0
        self._lists: list[list[int | str]] = []  # [kind, counter]
        self._row: list[str] | None = None
        self._cell: list[str] | None = None
        self.image_refs: list[str] = []

    # Line management -------------------------------------------------
    def _flush(self) -> None:
        text = "".join(self._current)
        self._current = []
        if self._pre_depth:
            body = text.rstrip("\n")
        else:
            body = _collapse(text)
        if body:
            self._lines.append(f"{self._prefix}{body}")
        self._prefix = ""

    def _blank(self) -> None:
        self._flush()
        if self._lines and self._lines[-1] != "":
            self._lines.append("")

    def _block_break(self, tag: str) -> None:
        if tag in _PARAGRAPH_BREAK:
            self._blank()
        else:
            self._flush()

    def _emit(self, text: str) -> None:
        if self._skip_depth:
            return
        if self._cell is not None:
            self._cell.append(text)
        else:
            self._current.append(text)

    # Parser callbacks -------------------------------------------------
    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        tag = tag.lower()
        if tag in _SKIP_CONTENT:
            if tag not in _VOID:
                self._skip_depth += 1
            return
        if self._skip_depth:
            return
        if tag == "img":
            self._image(dict(attrs))
            return
        if self._cell is not None and tag not in _ROW_TAGS:
            # Block markup inside a cell (paragraphs, lists, line breaks) stays on the row.
            self._cell.append(" ")
            return
        if tag == "br":
            if self._cell is not None:
                self._cell.append(" ")
            elif self._pre_depth:
                self._current.append("\n")
            else:
                self._flush()
            return
        if tag == "hr":
            self._blank()
            return
        if tag in _HEADINGS:
            self._blank()
            self._prefix = "#" * _HEADINGS[tag] + " "
            return
        if tag in {"ul", "ol"}:
            self._flush()
            self._lists.append([tag, 0])
            return
        if tag == "li":
            self._flush()
            depth = max(len(self._lists) - 1, 0)
            marker = "-"
            if self._lists and self._lists[-1][0] == "ol":
                self._lists[-1][1] = int(self._lists[-1][1]) + 1
                marker = f"{self._lists[-1][1]}."
            self._prefix = "  " * depth + marker + " "
            return
        if tag == "tr":
            self._flush()
            self._row = []
            return
        if tag in {"td", "th"}:
            if self._row is None:
                self._flush()
                self._row = []
            self._cell = []
            return
        if tag == "pre":
            self._blank()
            self._pre_depth += 1
            return
        if tag in _BLOCK:
            self._block_break(tag)

    def handle_endtag(self, tag: str) -> None:
        tag = tag.lower()
        if tag in _SKIP_CONTENT:
            if self._skip_depth:
                self._skip_depth -= 1
            return
        if self._skip_depth:
            return
        if self._cell is not None and tag not in _ROW_TAGS:
            self._cell.append(" ")
            return
        if tag in {"td", "th"}:
            if self._row is not None and self._cell is not None:
                self._row.append(_collapse("".join(self._cell)))
            self._cell = None
            return
        if tag == "tr":
            if self._cell is not None and self._row is not None:
                self._row.append(_collapse("".join(self._cell)))
                self._cell = None
            if self._row is not None and any(self._row):
                self._lines.append("| " + " | ".join(self._row) + " |")
            self._row = None
            return
        if tag in _HEADINGS:
            self._blank()
            return
        if tag in {"ul", "ol"}:
            self._flush()
            if self._lists:
                self._lists.pop()
            if not self._lists:
                self._blank()
            return
        if tag == "li":
            self._flush()
            return
        if tag == "pre":
            self._flush()
            self._pre_depth = max(self._pre_depth - 1, 0)
            self._blank()
            return
        if tag in _BLOCK:
            self._block_break(tag)

    def handle_startendtag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        self.handle_starttag(tag, attrs)
        if tag.lower() not in _VOID:
            self.handle_endtag(tag)

    def handle_data(self, data: str) -> None:
        self._emit(data)

    def _image(self, attrs: Mapping[str, str | None]) -> None:
        attachment_id = attachment_id_from_src(attrs.get("src")) or attachment_id_from_src(attrs.get("data-src"))
        alt = safe_inline_text(str(attrs.get("alt") or ""), _MAX_ALT_CHARS)
        description = ""
        if attachment_id:
            if attachment_id not in self.image_refs:
                self.image_refs.append(attachment_id)
            description = safe_inline_text(self._descriptions.get(attachment_id, ""), _MAX_DESCRIPTION_CHARS)
        if description:
            text = f"[Screenshot: {description}]"
        elif alt:
            text = f"[Image: {alt}]"
        else:
            text = "[Image]"
        self._emit(f" {text} ")

    def result(self) -> str:
        if self._cell is not None and self._row is not None:
            self._row.append(_collapse("".join(self._cell)))
        if self._row:
            self._lines.append("| " + " | ".join(self._row) + " |")
        self._flush()
        text = "\n".join(self._lines)
        return re.sub(r"\n{3,}", "\n\n", text).strip()


def looks_like_html(value: str) -> bool:
    return bool(_TAG_LIKE.search(value or ""))


def html_to_text(value: str | None, image_descriptions: Mapping[str, str] | None = None) -> str:
    """Convert stored document HTML into light Markdown suitable for indexing.

    Plain text or Markdown input (no tags) is returned with only trailing
    whitespace normalized, so authored line structure is preserved.
    """
    source = str(value or "")
    if not looks_like_html(source):
        lines = [line.rstrip() for line in source.replace("\r\n", "\n").split("\n")]
        return re.sub(r"\n{3,}", "\n\n", "\n".join(lines)).strip()
    converter = _Converter(image_descriptions or {})
    converter.feed(source)
    converter.close()
    return converter.result()


def attachment_image_refs(value: str | None) -> list[str]:
    """Return unique ``bifrost-attachment:`` image row IDs in document order."""
    source = str(value or "")
    if ATTACHMENT_SCHEME not in source:
        return []
    converter = _Converter({})
    converter.feed(source)
    converter.close()
    return list(converter.image_refs)
