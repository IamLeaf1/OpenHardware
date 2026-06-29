r"""
End-to-end example using the skidlgen package API.

Builds the blinky circuit from a component list + an explicit connection list
(the same shape the web picker and an AI engine produce) and writes a fully
placed + routed schematic via SKiDL.

Run from the project root::

    # point at your KiCad symbol libraries (optional; the demo lib always works)
    set KICAD_SYMBOL_DIR=C:\Program Files\KiCad\9.0\share\kicad\symbols   # Windows
    python examples/blinky.py

Writes output/blinky.kicad_sch.

Circuit: an 8-pin demo MCU with a decoupling cap across its supply, plus an LED
driven from a GPIO through a current-limit resistor to ground.
"""

import os
import sys

# Allow running directly from the repo without installing the package.
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from skidlgen import ComponentSpec, build_and_generate


def main() -> str:
    components = [
        ComponentSpec("demo:MCU8", ref="U1", value="MCU8"),
        ComponentSpec("demo:C", ref="C1", value="100nF"),
        ComponentSpec("demo:LED", ref="D1", value="RED"),
        ComponentSpec("demo:R", ref="R1", value="330"),
    ]
    connections = [
        (("U1", "VCC"), ("C1", "1")),   # supply + decoupling cap
        (("U1", "GND"), ("C1", "2")),
        (("U1", "GND"), ("D1", "K")),   # LED cathode to ground
        (("U1", "IO0"), ("R1", "1")),   # GPIO -> resistor
        (("R1", "2"), ("D1", "A")),     # resistor -> LED anode
    ]

    path, warnings = build_and_generate(
        project_name="blinky",
        components=components,
        connections=connections,
        use_engine=True,
    )

    print(f"wrote {path}")
    if warnings:
        print(f"{len(warnings)} warning(s) (ERC/placement):")
        for w in warnings:
            print(f"  - {w}")
    return path


if __name__ == "__main__":
    main()
