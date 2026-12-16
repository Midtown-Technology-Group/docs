# Dashboard tiles

A tile is a status card on an organization's home page, pushed by a workflow,
integration or agent. Use one when another system owns the data (tickets, backups,
devices, contacts) and Docs should show a live summary of it, not a copy.

Each **source** owns at most one tile per organization. Writing again replaces it.
The app greys a tile out as stale once `stale_after_hours` passes without a write,
so a source that stops running is visible.

## Writing a tile

Write through the module or the workflow. Never write `docs-dash-tiles` directly:
the module validates the fields, derives the row id from (organization, source) and
stamps `updated_at`.

Inside this solution, import the module:

```python
from modules import dash_tiles

await dash_tiles.put(
    org_id, "halo.open-tickets",
    title="Open tickets", status="warning", value="12 open", detail="3 past SLA",
    link="https://halo.example.com/tickets?client=42", stale_after_hours=2,
)
await dash_tiles.remove(org_id, "halo.open-tickets")
```

From outside the solution, call the `docs_dash_tile_put` and `docs_dash_tile_remove`
workflows with the same fields. Both require Bifrost Docs Administrator.

Tile sources such as `ninjaone.devices` use the `ninjaone` integration's shared
branding. A provider administrator can update it in Integration sources for
existing and future tiles. Tile identity and status stay unchanged.
For per-device data, use an
[integration card](RECORD_UPSERT_SCOPE.md#integration-cards).

## Fields

| Field | Notes |
| --- | --- |
| `organization_id` | The Docs organization id. |
| `source_key` | `vendor.thing`, lowercase, 2–64 chars, e.g. `halo.open-tickets`. Stable: it is the tile's identity. |
| `title` | Short label, ≤ 60 chars. |
| `status` | `ok`, `warning`, `critical` or `unknown`. Sets the colour. |
| `value` | The headline: a count or a state (`12 open`, `All healthy`), ≤ 40 chars. |
| `message` | One optional line, ≤ 160 chars. |
| `detail` | Small grey line, ≤ 120 chars. |
| `html` | Optional rich body, ≤ 32 KB. See below. |
| `link` | An app path (`/org/{id}/domains`) or an `https://` URL. |
| `type_key` | Asset type the tile is about. Customer users see the tile only with that type granted; leave it empty for staff-only tiles. |
| `restricted` | `True` limits the tile to Docs administrators. |
| `stale_after_hours` | Set a little above your run interval. Default 24. |
| `sort` | Lower comes first. Default 100; site health uses 10. |

Text is trimmed and collapsed to one line. Keep tiles terse: a value, a colour, a
link. Put the explanation behind the link.

## HTML

Use `html` for a small table, list or inline SVG chart. It is sanitized in the
browser: scripts, event handlers, `<style>`, frames, forms and media are removed;
`id`, `name` and `target` attributes are dropped. Inline `style` attributes are
kept, and the body is clipped to the tile, scrolling past about 260 px.

- Links: `https://` opens in a new tab; app paths (`/org/...`) navigate in the app;
  anything else is removed.
- Images: `https://` or `data:image/png|gif|jpeg|webp` only.
- Colours: use the app's tokens so the tile works in light and dark themes, e.g.
  `var(--bf-ink)`, `var(--bf-muted)`, `var(--bf-line)`, `var(--bf-success)`,
  `var(--bf-warning)`, `var(--bf-danger)`, `var(--bf-primary)`.
- Tables and lists get default styling; plain markup usually looks right.
- When a tile has `html`, only its title links to `link`, so links inside the HTML
  work.
- Escape third-party text (`html.escape`) before putting it in markup.

```python
import html as h

rows = "".join(f"<tr><td>{h.escape(t['summary'])}</td><td>{t['age']}d</td></tr>" for t in oldest)
await dash_tiles.put(org_id, "halo.open-tickets", title="Open tickets", status="warning",
                     value="12 open", html=f"<table><tr><th>Oldest</th><th>Age</th></tr>{rows}</table>")
```

## Privacy

A tile is readable by everyone who can read its `type_key` in that organization.
Name only records those people may see. `functions/site_monitor.py` is the
reference: it counts restricted records but never names them.
