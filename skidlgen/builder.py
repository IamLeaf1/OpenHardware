"""
Build a SKiDL circuit from picked components + connections and emit a schematic.

Single entry point: :func:`build_and_generate`. It is stateless from the
caller's perspective -- it resets SKiDL's global circuit on every call, so it is
safe to invoke once per web request.
"""

from __future__ import annotations

import logging
import os
from dataclasses import dataclass
from typing import List, Optional, Sequence, Tuple

from skidl import ERC, Part, generate_schematic, reset

from .config import OUTPUT_DIR, configure_skidl
from .engine import auto_connect

# A connection is ((refA, pinA), (refB, pinB)); pin is a number or name.
Connection = Tuple[Tuple[str, str], Tuple[str, str]]


@dataclass
class ComponentSpec:
    """One picked component. ``lib_id`` is ``Library:Name`` (e.g. ``demo:R``)."""

    lib_id: str
    ref: Optional[str] = None
    value: str = ""


class _WarningCapture(logging.Handler):
    """Collects WARNING+ log records emitted by SKiDL during a build."""

    def __init__(self) -> None:
        super().__init__(level=logging.WARNING)
        self.messages: List[str] = []

    def emit(self, record: logging.LogRecord) -> None:
        try:
            self.messages.append(record.getMessage())
        except Exception:
            pass


def apply_connection_list(parts_by_ref: dict, connections: Sequence[Connection]) -> List[str]:
    """Apply a flat list of connections to already-instantiated parts.

    Each item is ``((refA, pinA), (refB, pinB))``. Unknown refs/pins are skipped
    and reported (so hallucinated LLM output can't crash generation). Returns a
    list of human-readable warnings for anything that couldn't be applied.
    """
    warnings: List[str] = []
    for conn in connections:
        try:
            (ref_a, pin_a), (ref_b, pin_b) = conn
        except (ValueError, TypeError):
            warnings.append(f"skip: malformed connection {conn!r}")
            continue
        ca, cb = parts_by_ref.get(ref_a), parts_by_ref.get(ref_b)
        if ca is None or cb is None:
            warnings.append(f"skip: unknown component(s) {ref_a!r}/{ref_b!r}")
            continue
        try:
            ca[str(pin_a)] += cb[str(pin_b)]
        except Exception as exc:  # unknown pin, etc.
            warnings.append(f"skip: {ref_a}.{pin_a} <-> {ref_b}.{pin_b}: {exc}")
    return warnings


def build_and_generate(
    project_name: str,
    components: Sequence[ComponentSpec],
    connections: Optional[Sequence[Connection]] = None,
    use_engine: bool = True,
    output_dir: Optional[str] = None,
) -> Tuple[str, List[str]]:
    """Build the circuit and write ``<project_name>.kicad_sch``.

    Returns ``(path, warnings)``. ``warnings`` includes skipped connections plus
    any ERC / schematic-generation warnings captured from SKiDL.
    """
    if not components:
        raise ValueError("no components provided")

    output_dir = output_dir or OUTPUT_DIR
    os.makedirs(output_dir, exist_ok=True)

    # Fresh global circuit, then (re)configure library search paths.
    reset()
    configure_skidl()

    warnings: List[str] = []

    # --- instantiate parts ---------------------------------------------- #
    parts_by_ref: dict = {}
    for spec in components:
        if ":" not in spec.lib_id:
            raise ValueError(f"lib_id must be 'Library:Name', got {spec.lib_id!r}")
        lib, name = spec.lib_id.split(":", 1)
        kwargs = {}
        if spec.value:
            kwargs["value"] = spec.value
        if spec.ref:
            kwargs["ref"] = spec.ref
        part = Part(lib, name, **kwargs)
        parts_by_ref[part.ref] = part

    # --- connections ----------------------------------------------------- #
    if connections:
        warnings += apply_connection_list(parts_by_ref, connections)
    if use_engine:
        auto_connect(list(parts_by_ref.values()))

    # --- ERC + generate (capture SKiDL's warnings) ----------------------- #
    # SKiDL logs through its own non-propagating loggers, so attach to them
    # directly rather than the root logger.
    capture = _WarningCapture()
    skidl_loggers = [logging.getLogger("skidl"), logging.getLogger("ERC_Logger")]
    for lg in skidl_loggers:
        lg.addHandler(capture)
    try:
        ERC()
        safe = _safe(project_name)
        generate_schematic(filepath=output_dir, top_name=safe)
    finally:
        for lg in skidl_loggers:
            lg.removeHandler(capture)

    warnings += capture.messages

    path = os.path.join(output_dir, f"{safe}.kicad_sch")
    return path, warnings


def _safe(name: str) -> str:
    keep = "-_."
    cleaned = "".join(c if c.isalnum() or c in keep else "_" for c in (name or "")).strip("_")
    return cleaned or "untitled"
