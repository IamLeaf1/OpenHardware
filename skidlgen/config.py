"""
Shared SKiDL configuration: tooling, library search paths, and standard dirs.

SKiDL keeps global state (the default circuit, the library search paths, the
active tool). ``configure_skidl`` makes that state deterministic for this
project so the builder, the library browser, the examples and the AI engine all
agree on where parts come from and which KiCad format to target.
"""

from __future__ import annotations

import os
from typing import Iterable, List, Optional

from skidl import KICAD9, lib_search_paths, set_default_tool

# Project layout.
_PROJECT_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
LIBS_DIR = os.path.join(_PROJECT_ROOT, "libs")
OUTPUT_DIR = os.path.join(_PROJECT_ROOT, "output")

# Target the KiCad 9 library format/tooling (matches the installed KiCad and the
# generate_schematic backend). KiCad migrates files forward, so output opens in
# newer KiCad too.
DEFAULT_TOOL = KICAD9

# OS-specific separator for the KICAD_SYMBOL_DIR environment variable.
_ENV_SEP = ";" if os.name == "nt" else ":"


def _env_lib_dirs() -> List[str]:
    raw = os.environ.get("KICAD_SYMBOL_DIR", "")
    return [d for d in raw.split(_ENV_SEP) if d.strip()]


def configure_skidl(extra_lib_dirs: Optional[Iterable[str]] = None) -> List[str]:
    """Set the default tool and ensure our library dirs are searched.

    Safe to call repeatedly (e.g. once per web request after ``reset()``).
    Returns the resulting library search-path list for the active tool.

    Search order (first match wins): bundled ``libs/`` -> any ``extra_lib_dirs``
    -> ``KICAD_SYMBOL_DIR`` entries -> SKiDL's built-in defaults.
    """
    set_default_tool(DEFAULT_TOOL)

    # Build the list of dirs we want at the front, most-specific first. We insert
    # in reverse so the final order is: LIBS_DIR, extra..., env...
    wanted: List[str] = []
    wanted.extend(_env_lib_dirs())
    if extra_lib_dirs:
        wanted.extend(d for d in extra_lib_dirs if d)
    wanted.append(LIBS_DIR)  # appended last -> inserted last -> ends up first

    paths = lib_search_paths[DEFAULT_TOOL]
    for d in wanted:
        if d and d not in paths:
            paths.insert(0, d)
    return paths
