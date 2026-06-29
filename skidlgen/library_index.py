"""
Browse KiCad symbol libraries for the picker UI, backed by SKiDL.

The picker needs three things: the list of libraries, the symbols in a library,
and the pins/metadata of one symbol. We resolve these lazily via SKiDL's
``SchLib`` (which caches parsed libraries in-memory and pickles them to disk),
so we never eagerly parse every library on startup.
"""

from __future__ import annotations

import os
import re
from typing import Dict, List, Optional

from skidl import SchLib, lib_search_paths

from .config import DEFAULT_TOOL, configure_skidl

# Map SKiDL's pin-function enum names to KiCad-style electrical-type strings
# (what the picker UI expects to display).
_PIN_TYPE = {
    "INPUT": "input",
    "OUTPUT": "output",
    "BIDIR": "bidirectional",
    "TRISTATE": "tri_state",
    "PASSIVE": "passive",
    "UNSPEC": "unspecified",
    "PWRIN": "power_in",
    "PWROUT": "power_out",
    "OPENCOLL": "open_collector",
    "OPENEMIT": "open_emitter",
    "PULLUP": "pullup",
    "PULLDN": "pulldown",
    "NOCONNECT": "no_connect",
    "FREE": "free",
}

# A symbol definition line in a .kicad_sym. Sub-unit symbols are named like
# "R_0_1" / "MCU8_1_1"; top-level (real) symbols are not, so we exclude the
# unit suffix to count parts regardless of indentation style.
_SYMBOL_NAME_RE = re.compile(r'\(symbol "([^"]+)"')
_UNIT_SUFFIX_RE = re.compile(r"_\d+_\d+$")


def _pin_type(func) -> str:
    name = getattr(func, "name", str(func))
    return _PIN_TYPE.get(name, str(name).lower())


def _discover_lib_files() -> Dict[str, str]:
    """nickname -> path for every .kicad_sym on the search path (first wins)."""
    configure_skidl()
    found: Dict[str, str] = {}
    for d in lib_search_paths[DEFAULT_TOOL]:
        if not d or not os.path.isdir(d):
            continue
        try:
            entries = sorted(os.listdir(d))
        except OSError:
            continue
        for fname in entries:
            if not fname.endswith(".kicad_sym"):
                continue
            nickname = fname[: -len(".kicad_sym")]
            found.setdefault(nickname, os.path.join(d, fname))
    return found


def _count_top_symbols(path: str) -> int:
    """Cheap count of top-level symbols (avoids a full parse).

    Counts ``(symbol "Name")`` entries whose name is not a unit sub-symbol
    (``Name_<unit>_<style>``), so nested graphic/pin units aren't double counted.
    """
    count = 0
    try:
        with open(path, "r", encoding="utf-8") as fh:
            for line in fh:
                m = _SYMBOL_NAME_RE.search(line)
                if m and not _UNIT_SUFFIX_RE.search(m.group(1)):
                    count += 1
    except OSError:
        return 0
    return count


def list_libraries() -> List[dict]:
    """All discoverable libraries with a cheap symbol count."""
    return [
        {"nickname": nick, "symbol_count": _count_top_symbols(path)}
        for nick, path in _discover_lib_files().items()
    ]


def _load_lib(nickname: str) -> Optional[SchLib]:
    if nickname not in _discover_lib_files():
        return None
    try:
        return SchLib(nickname)
    except Exception:
        return None


def list_symbols(nickname: str) -> List[dict]:
    """Symbols in one library (lib_id, name, pin_count, description)."""
    lib = _load_lib(nickname)
    if lib is None:
        return []
    out: List[dict] = []
    for part in lib.parts:
        out.append(
            {
                "lib_id": f"{nickname}:{part.name}",
                "name": part.name,
                "pin_count": len(part.pins),
                "description": getattr(part, "description", "") or "",
            }
        )
    out.sort(key=lambda s: s["name"])
    return out


def get_symbol(nickname: str, name: str) -> Optional[dict]:
    """One symbol's pins + metadata, or ``None`` if not found."""
    lib = _load_lib(nickname)
    if lib is None:
        return None
    try:
        part = lib[name]
    except Exception:
        part = None
    if part is None:
        return None
    # SKiDL may return a list if the name is ambiguous; take the first.
    if isinstance(part, (list, tuple)):
        if not part:
            return None
        part = part[0]
    return {
        "lib_id": f"{nickname}:{part.name}",
        "description": getattr(part, "description", "") or "",
        "datasheet": getattr(part, "datasheet", "") or "",
        "default_value": getattr(part, "value", "") or part.name,
        "pins": [
            {"number": str(p.num), "name": p.name or "~", "type": _pin_type(p.func)}
            for p in part.pins
        ],
    }
