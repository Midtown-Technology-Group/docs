# Racks

Racks record what is mounted where, and what is plugged into what. Open **Racks** in an
organization's sidebar.

## What you can record

- **Racks.** Name, location, room, height in units, status and power capacity. Units number
  from the bottom up unless you choose top down. Changing that relabels the units and moves
  nothing.
- **Equipment.** Role, size, position, front or rear mounting, make, model, serial number,
  power draw and ports. Equipment can also be 0U (side mounted) or not in a rack at all.
  Link it to a documentation asset and that asset's page shows its rack and position.
- **Cables.** One cable joins two ports. Each port takes one cable, and power runs from an
  outlet to an inlet.
- **Hardware library.** Makes and models shared by every organization, used to fill in new
  equipment. Changing the library never changes equipment already added. Leave customer names
  out of it: every Docs user can read it.

Drag equipment to move it within a rack, between front and rear, or in from "Not in a rack".
**Edit or move** does the same from the keyboard and offers only positions that fit.

Name a run of ports with a range: `Gi1/0/[1-48]` adds 48 ports.

## Rules

- Two devices cannot share a unit, unless both are half depth and mount from opposite sides.
- A rack cannot be made shorter than its highest equipment.
- Deleting a rack keeps its equipment and cables; the equipment is listed as not in a rack.
- Deleting equipment deletes its cables. The linked asset is kept.
- A connected port must be disconnected before it can be removed or change kind.
- Rack power draw adds up equipment figures and leaves out UPSs and PDUs, which pass power on.

Changes are in the audit trail. Racks have no revision history, so a deletion cannot be
restored from the app.

## Access

Racks are their own record type. Customers see none until an administrator grants **Racks** in
Settings → Customer access, including where customers have the built-in default. Staff limited to
certain record types need it in Settings → Staff access. Editors can change racks; only provider
Editors can change the hardware library.

On an install that already has a saved sidebar layout, Racks appears below the sections until an
administrator moves it in Settings → Navigation.

## How it works

The browser reads `docs-racks`, `docs-rack-devices`, `docs-rack-cables` and
`docs-rack-device-types` under table policies and cannot write to them. Every change goes through
`functions/racks.py`, which takes a lock on each rack, device and linked asset involved, checks
the current rows and then writes. Two people using the same unit or port at once cannot both
succeed. The locks are the ones other record writes use, in `docs-record-writes`: a worker that is
killed mid-write leaves its lock row, and that record refuses changes until a platform
administrator deletes the row.

Racks, equipment and cables are included in CSV exports. Catalog search, including the
Documentation Agent's, finds racks and equipment. Runbooks do not include them, and the Staff
Agent cannot edit them. There is no NetBox import and no tracing of a path
through patch panels.
