"""
The connection engine -- the plug-in point for automatic netlist logic.

Given a set of components, decide which pins connect, and express that using
SKiDL's connection syntax.

``auto_connect`` is a deliberately dumb placeholder: it ties together every pin
that shares a power-rail name (all ``VCC`` together, all ``GND`` together, etc.)
so the pipeline produces a non-empty, valid schematic out of the box. Replace
its body with the real thing -- rules/templates, an LLM that emits connections,
or constraint solving. When an LLM returns a flat connection list, validate and
apply it with :func:`skidlgen.builder.apply_connection_list`, then let SKiDL's
``ERC()`` catch electrical mistakes before the schematic is written.
"""

from __future__ import annotations

from collections import defaultdict
from typing import Dict, Iterable, List

from skidl import Net

# Pin names treated as global rails by the placeholder logic.
DEFAULT_POWER_RAILS = ("VCC", "VDD", "GND", "VSS", "3V3", "+3V3", "5V", "+5V")


def auto_connect(parts: Iterable, power_rails: Iterable[str] = DEFAULT_POWER_RAILS) -> None:
    """Populate connections on already-instantiated SKiDL ``parts``.

    >>> PLACEHOLDER LOGIC -- REPLACE THIS BODY <<<

    Currently: groups pins by matching rail name and merges each group onto a
    named net. Pins already connected elsewhere are merged in (SKiDL unions nets
    when a pin joins another), so this composes safely with explicit
    connections applied beforehand.
    """
    rails_upper = {r.upper(): r for r in power_rails}
    groups: Dict[str, List] = defaultdict(list)

    for part in parts:
        for pin in part.pins:
            key = (pin.name or "").upper()
            if key in rails_upper:
                groups[rails_upper[key]].append(pin)

    for rail_name, pins in groups.items():
        if not pins:
            continue
        net = Net(rail_name)
        for pin in pins:
            net += pin

    # --- Everything below is intentionally NOT done for you -------------- #
    # signal routing, bypass caps, pull-ups, bus connections, etc.
    # Add your rules / templates / model calls here.
