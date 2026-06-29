r"""
The blinky circuit written in raw SKiDL -- the natural output format for a
trained AI engine (Part / Net / += ).

This is the lower-level counterpart to examples/blinky.py (which uses the
skidlgen package API). It talks to SKiDL directly and calls generate_schematic()
itself.

Run from the project root::

    set KICAD_SYMBOL_DIR=C:\Program Files\KiCad\9.0\share\kicad\symbols   # Windows
    python examples/blinky_skidl.py

Writes output/blinky_skidl.kicad_sch (a fully placed + routed schematic).

Circuit: an 8-pin demo MCU with a decoupling cap across its supply, plus an LED
driven from a GPIO through a current-limit resistor to ground.
"""

import os

from skidl import (
    KICAD9,
    ERC,
    Net,
    Part,
    generate_schematic,
    lib_search_paths,
    set_default_tool,
)

_PROJECT_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
_LIBS_DIR = os.path.join(_PROJECT_ROOT, "libs")
_OUTPUT_DIR = os.path.join(_PROJECT_ROOT, "output")

# Target KiCad 9 and make the bundled demo library discoverable.
set_default_tool(KICAD9)
if _LIBS_DIR not in lib_search_paths[KICAD9]:
    lib_search_paths[KICAD9].insert(0, _LIBS_DIR)


def build() -> None:
    # --- components (refs auto-assigned: U1, C1, D1, R1) ----------------- #
    mcu = Part("demo", "MCU8", value="MCU8")
    cap = Part("demo", "C", value="100nF")
    led = Part("demo", "LED", value="RED")
    res = Part("demo", "R", value="330")

    # --- connectivity ---------------------------------------------------- #
    vcc = Net("VCC")
    gnd = Net("GND")
    vcc += mcu["VCC"], cap[1]
    gnd += mcu["GND"], cap[2], led["K"]
    mcu["IO0"] += res[1]
    res[2] += led["A"]

    # --- validate + emit ------------------------------------------------- #
    ERC()
    os.makedirs(_OUTPUT_DIR, exist_ok=True)
    generate_schematic(filepath=_OUTPUT_DIR, top_name="blinky_skidl")
    print(f"wrote {os.path.join(_OUTPUT_DIR, 'blinky_skidl.kicad_sch')}")


if __name__ == "__main__":
    build()
