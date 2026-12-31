"""Rack geometry and input rules shared by the rack workflows.

Positions are stored as the lowest unit a device occupies, counted from the
bottom of the rack. A rack that is labelled from the top down only changes how
the app numbers its units, so relabelling never moves equipment.
"""

from __future__ import annotations

from typing import Any, Iterable, Mapping

from bifrost import UserError

MAX_RACK_UNITS = 100
MAX_PORTS = 256
MAX_WATTS = 1_000_000
FACES = ("front", "rear")
RACK_STATUSES = ("active", "planned", "reserved", "decommissioned")
DEVICE_STATUSES = ("active", "planned", "staged", "offline", "decommissioning")
DEVICE_ROLES = (
    "server", "storage", "switch", "router", "firewall", "wireless", "patch-panel", "kvm",
    "ups", "pdu", "shelf", "cable-management", "blank", "reserved", "other",
)
PORT_KINDS = ("network", "fiber", "console", "power-inlet", "power-outlet")
CABLE_KINDS = ("copper", "fiber", "dac", "console", "power", "other")
CABLE_STATUSES = ("connected", "planned", "decommissioning")
CABLE_COLORS = ("", "black", "white", "gray", "blue", "green", "yellow", "orange", "red", "purple", "pink", "aqua")

RACK_DEFAULTS = {
    "status": "active", "height_u": 42, "top_down": False, "location_id": None, "room": None,
    "serial_number": None, "asset_tag": None, "power_capacity_w": None, "notes": None,
}
HARDWARE_DEFAULTS = {
    "role": "other", "manufacturer": None, "model": None, "u_height": 1, "full_depth": True,
    "power_draw_w": None, "ports": [],
}
DEVICE_DEFAULTS = {
    **HARDWARE_DEFAULTS, "status": "active", "rack_id": None, "position_u": None, "face": "front",
    "asset_id": None, "serial_number": None, "asset_tag": None, "notes": None,
}
CABLE_DEFAULTS = {"kind": "copper", "status": "connected", "label": None, "color": None, "length_cm": None, "notes": None}
CABLE_ENDS = ("a_device_id", "a_port", "b_device_id", "b_port")

_TEXT_LIMITS = {"room": 200, "serial_number": 200, "asset_tag": 200, "manufacturer": 200, "model": 200, "label": 200, "notes": 10_000}


def _text(value: Any, field: str, limit: int, *, required: bool = False) -> str | None:
    if value is None or (isinstance(value, str) and not value.strip()):
        if required:
            raise UserError(f"{_label(field)} is required")
        return None
    if not isinstance(value, str) or len(value.strip()) > limit:
        raise UserError(f"{_label(field)} must be text of at most {limit} characters")
    return value.strip()


def _label(field: str) -> str:
    return field.replace("_", " ").capitalize()


def _choice(value: Any, field: str, choices: tuple[str, ...]) -> str:
    if value not in choices:
        raise UserError(f"Choose a valid {field.replace('_', ' ')}")
    return value


def _whole(value: Any, field: str, low: int, high: int, *, required: bool = False) -> int | None:
    if value is None and not required:
        return None
    # bool is an int subclass; True must not become unit 1.
    if type(value) is not int or not low <= value <= high:
        raise UserError(f"{_label(field)} must be a whole number from {low} to {high}")
    return value


def _flag(value: Any, field: str) -> bool:
    if not isinstance(value, bool):
        raise UserError(f"{_label(field)} must be true or false")
    return value


def _fields(values: Any, allowed: Iterable[str]) -> dict[str, Any]:
    if not isinstance(values, Mapping) or not values:
        raise UserError("Supply the values to save")
    unknown = sorted(str(key) for key in set(values) - set(allowed))
    if unknown:
        raise UserError(f"Fields that cannot be edited: {', '.join(unknown)[:200]}")
    return dict(values)


def clean_ports(value: Any) -> list[dict[str, str]]:
    if not isinstance(value, list) or len(value) > MAX_PORTS:
        raise UserError(f"Ports must be a list of at most {MAX_PORTS}")
    ports: list[dict[str, str]] = []
    seen: set[str] = set()
    for item in value:
        if not isinstance(item, Mapping) or set(item) != {"name", "kind"}:
            raise UserError("Each port needs a name and a kind")
        name = _text(item["name"], "port name", 64, required=True)
        assert name is not None
        if name.casefold() in seen:
            raise UserError(f"Port {name} is listed twice")
        seen.add(name.casefold())
        ports.append({"name": name, "kind": _choice(item["kind"], "port kind", PORT_KINDS)})
    return ports


def _clean(field: str, value: Any) -> Any:
    if field == "name":
        return _text(value, "name", 200, required=True)
    if field in _TEXT_LIMITS:
        return _text(value, field, _TEXT_LIMITS[field])
    if field in {"location_id", "rack_id", "asset_id"}:
        return _text(value, field, 128)
    if field in CABLE_ENDS:
        return _text(value, field, 128, required=True)
    if field in {"power_capacity_w", "power_draw_w"}:
        return _whole(value, field, 0, MAX_WATTS)
    if field in {"top_down", "full_depth"}:
        return _flag(value, field)
    if field == "height_u":
        return _whole(value, "rack height", 1, MAX_RACK_UNITS, required=True)
    if field == "u_height":
        return _whole(value, "device height", 0, MAX_RACK_UNITS, required=True)
    if field == "position_u":
        return _whole(value, "position", 1, MAX_RACK_UNITS)
    if field == "face":
        return _choice(value, "face", FACES)
    if field == "role":
        return _choice(value, "role", DEVICE_ROLES)
    if field == "ports":
        return clean_ports(value)
    if field == "color":
        return _choice(value or "", "color", CABLE_COLORS) or None
    if field == "length_cm":
        return _whole(value, field, 1, 10_000_000)
    raise UserError(f"Fields that cannot be edited: {field}")


def _merge(existing: Mapping[str, Any] | None, values: Any, defaults: Mapping[str, Any], extra: tuple[str, ...],
           choices: Mapping[str, tuple[str, ...]]) -> dict[str, Any]:
    """The complete record after a create or a partial edit."""
    editable = (*extra, *defaults)
    changes = {
        key: _choice(value, key, choices[key]) if key in choices else _clean(key, value)
        for key, value in _fields(values, editable).items()
    }
    base = {**defaults, **{key: existing.get(key) for key in editable if key in existing}} if existing else dict(defaults)
    merged = {**base, **changes}
    for field in extra:
        if not merged.get(field):
            raise UserError(f"{_label(field)} is required")
    return merged


def clean_rack(existing: Mapping[str, Any] | None, values: Any) -> dict[str, Any]:
    return _merge(existing, values, RACK_DEFAULTS, ("name",), {"status": RACK_STATUSES})


def clean_device_type(existing: Mapping[str, Any] | None, values: Any) -> dict[str, Any]:
    return _merge(existing, values, HARDWARE_DEFAULTS, ("name",), {})


def clean_device(existing: Mapping[str, Any] | None, values: Any) -> dict[str, Any]:
    device = _merge(existing, values, DEVICE_DEFAULTS, ("name",), {"status": DEVICE_STATUSES})
    if not device["rack_id"] or device["u_height"] == 0:
        # Unracked and zero-U (side-mounted) equipment occupies no unit.
        device["position_u"] = None
    elif device["position_u"] is None:
        raise UserError("Choose a position in the rack")
    return device


def clean_cable(existing: Mapping[str, Any] | None, values: Any) -> dict[str, Any]:
    cable = _merge(existing, values, CABLE_DEFAULTS, CABLE_ENDS, {"kind": CABLE_KINDS, "status": CABLE_STATUSES})
    if (cable["a_device_id"], cable["a_port"]) == (cable["b_device_id"], cable["b_port"]):
        raise UserError("A cable needs two different ports")
    return cable


def units(device: Mapping[str, Any]) -> range:
    """Units a device occupies, empty when it is unracked or zero-U."""
    start, height = device.get("position_u"), device.get("u_height")
    return range(start, start + height) if isinstance(start, int) and isinstance(height, int) else range(0)


def overlaps(left: Mapping[str, Any], right: Mapping[str, Any]) -> bool:
    a, b = units(left), units(right)
    if not a or not b or a.start >= b.stop or b.start >= a.stop:
        return False
    return bool(left.get("full_depth") or right.get("full_depth") or left.get("face") == right.get("face"))


def unit_label(rack: Mapping[str, Any], unit: int) -> int:
    return rack["height_u"] - unit + 1 if rack.get("top_down") else unit


def check_fit(rack: Mapping[str, Any], device: Mapping[str, Any], others: Iterable[Mapping[str, Any]]) -> None:
    occupied = units(device)
    if not occupied:
        return
    if occupied.stop - 1 > rack["height_u"]:
        raise UserError(f"{device['name']} does not fit: the rack is {rack['height_u']}U tall")
    for other in others:
        if overlaps(device, other):
            shared = sorted(unit_label(rack, unit) for unit in set(occupied) & set(units(other)))
            raise UserError(f"U{shared[0]} is already used by {other.get('name') or 'another device'}")


def port_kind(device: Mapping[str, Any], name: str) -> str | None:
    return next((port["kind"] for port in device.get("ports") or [] if port.get("name") == name), None)


def check_cable_kinds(kind: str, a_kind: str, b_kind: str) -> None:
    power = {"power-inlet", "power-outlet"}
    if {a_kind, b_kind} & power or kind == "power":
        if {a_kind, b_kind} != power:
            raise UserError("A power cable connects one outlet to one inlet")
        if kind != "power":
            raise UserError("Power ports need a power cable")
