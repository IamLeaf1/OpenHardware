"""
skidlgen -- turn picked components + connections into a KiCad schematic file,
using SKiDL as the description + placement/routing backend.

Pipeline:  components + connections  ->  SKiDL Circuit  ->  ERC  ->
           generate_schematic()  ->  .kicad_sch

SKiDL owns the circuit model, the connection syntax, electrical-rule checking,
and the schematic output (placement + routing).

Quick start::

    from skidlgen import build_and_generate, ComponentSpec

    path, warnings = build_and_generate(
        project_name="blinky",
        components=[
            ComponentSpec("demo:MCU8", ref="U1", value="MCU8"),
            ComponentSpec("demo:R", ref="R1", value="330"),
        ],
        connections=[(("U1", "IO0"), ("R1", "1"))],
        use_engine=True,
    )
"""

from .builder import ComponentSpec, build_and_generate, apply_connection_list
from .engine import auto_connect, DEFAULT_POWER_RAILS
from .library_index import list_libraries, list_symbols, get_symbol
from .config import configure_skidl, LIBS_DIR, OUTPUT_DIR

__version__ = "0.2.0"

__all__ = [
    "ComponentSpec",
    "build_and_generate",
    "apply_connection_list",
    "auto_connect",
    "DEFAULT_POWER_RAILS",
    "list_libraries",
    "list_symbols",
    "get_symbol",
    "configure_skidl",
    "LIBS_DIR",
    "OUTPUT_DIR",
]
