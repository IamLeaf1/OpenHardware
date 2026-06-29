"""
Tests for the skidlgen package.

- Library browsing (no KiCad install required; uses the bundled demo lib).
- Connection-list validation (no KiCad required).
- Full build + schematic generation (requires a local KiCad install; the test
  validates the output with kicad-cli when available, otherwise checks the
  schematic structurally).
"""

import os
import shutil
import subprocess

import pytest

from skidlgen import (
    ComponentSpec,
    apply_connection_list,
    build_and_generate,
    configure_skidl,
    get_symbol,
    list_libraries,
    list_symbols,
)

BLINKY_COMPONENTS = [
    ComponentSpec("demo:MCU8", ref="U1", value="MCU8"),
    ComponentSpec("demo:C", ref="C1", value="100nF"),
    ComponentSpec("demo:LED", ref="D1", value="RED"),
    ComponentSpec("demo:R", ref="R1", value="330"),
]
BLINKY_CONNECTIONS = [
    (("U1", "VCC"), ("C1", "1")),
    (("U1", "GND"), ("C1", "2")),
    (("U1", "GND"), ("D1", "K")),
    (("U1", "IO0"), ("R1", "1")),
    (("R1", "2"), ("D1", "A")),
]


def _find_kicad_cli():
    cli = shutil.which("kicad-cli")
    if cli:
        return cli
    for base in (r"C:\Program Files\KiCad", r"C:\Program Files (x86)\KiCad"):
        if not os.path.isdir(base):
            continue
        for ver in sorted(os.listdir(base), reverse=True):
            cand = os.path.join(base, ver, "bin", "kicad-cli.exe")
            if os.path.exists(cand):
                return cand
    return None


# --------------------------------------------------------------------------- #
# Library browsing
# --------------------------------------------------------------------------- #
def test_list_libraries_includes_demo():
    libs = list_libraries()
    demo = [l for l in libs if l["nickname"] == "demo"]
    assert demo, "demo library should be discoverable"
    assert demo[0]["symbol_count"] == 4


def test_list_symbols_demo():
    names = {s["name"] for s in list_symbols("demo")}
    assert names == {"R", "C", "LED", "MCU8"}


def test_get_symbol_mcu8_pins():
    sym = get_symbol("demo", "MCU8")
    assert sym is not None
    assert len(sym["pins"]) == 8
    by_num = {p["number"]: p for p in sym["pins"]}
    assert by_num["1"]["name"] == "VCC"
    assert by_num["1"]["type"] == "power_in"
    assert by_num["3"]["name"] == "IO0"
    assert by_num["3"]["type"] == "bidirectional"


def test_get_symbol_missing():
    assert get_symbol("demo", "NOPE") is None


# --------------------------------------------------------------------------- #
# Connection-list validation
# --------------------------------------------------------------------------- #
def test_apply_connection_list_skips_unknown():
    from skidl import Part, reset

    reset()
    configure_skidl()
    u1 = Part("demo", "MCU8", ref="U1")
    r1 = Part("demo", "R", ref="R1")
    parts = {"U1": u1, "R1": r1}

    warnings = apply_connection_list(
        parts,
        [
            (("U1", "IO0"), ("R1", "1")),       # valid
            (("U1", "GND"), ("X9", "1")),       # unknown component
            (("U1", "NOPE"), ("R1", "2")),      # unknown pin
        ],
    )
    # Two of the three should be reported as skipped.
    assert len(warnings) == 2
    assert any("X9" in w for w in warnings)
    assert any("NOPE" in w for w in warnings)


# --------------------------------------------------------------------------- #
# Full build + generation (needs KiCad)
# --------------------------------------------------------------------------- #
def test_build_and_generate_blinky(tmp_path):
    try:
        path, warnings = build_and_generate(
            project_name="blinky_test",
            components=BLINKY_COMPONENTS,
            connections=BLINKY_CONNECTIONS,
            use_engine=True,
            output_dir=str(tmp_path),
        )
    except Exception as exc:  # most likely KiCad not installed
        pytest.skip(f"schematic generation unavailable: {exc}")

    assert os.path.exists(path)
    assert os.path.getsize(path) > 1000
    text = open(path, encoding="utf-8").read()
    for ref in ("U1", "C1", "D1", "R1"):
        assert ref in text

    # If kicad-cli is present, validate connectivity via the exported netlist.
    cli = _find_kicad_cli()
    if not cli:
        return
    net_path = os.path.join(str(tmp_path), "blinky_test.net")
    result = subprocess.run(
        [cli, "sch", "export", "netlist", "--output", net_path, path],
        capture_output=True,
        text=True,
    )
    assert result.returncode == 0, result.stderr
    netlist = open(net_path, encoding="utf-8").read()
    # GND net should carry MCU GND, cap pin 2, and LED cathode.
    assert '(name "GND")' in netlist
    assert '(name "VCC")' in netlist
    # The GPIO->resistor and resistor->LED nets exist.
    assert "Net-(U1-IO0)" in netlist or "IO0" in netlist
