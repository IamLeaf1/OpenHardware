"""
Web server for the component picker.

Serves the static picker page and a small JSON API over the ``skidlgen``
package (SKiDL-backed circuit build + schematic generation):

    GET  /api/libraries                      -> available libraries
    GET  /api/libraries/{nickname}/symbols   -> symbols in a library
    GET  /api/symbols/{nickname}/{name}      -> one symbol's pins + metadata
    POST /api/generate                       -> build + download a .kicad_sch

The picker chooses *components*. Connections are decided by the connection
engine (skidlgen.engine.auto_connect) and/or an explicit connection list, then
SKiDL runs ERC and emits a fully placed + routed schematic. Run with
``python run.py`` from the project root.

Real KiCad libraries are browsable by setting KICAD_SYMBOL_DIR (the SKiDL
library search path picks them up).
"""

from __future__ import annotations

import os
from typing import Any, Dict, List, Optional, Tuple

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse, PlainTextResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from skidlgen import (
    ComponentSpec,
    build_and_generate,
    get_symbol,
    list_libraries,
    list_symbols,
)

_THIS_DIR = os.path.dirname(os.path.abspath(__file__))
_STATIC_DIR = os.path.join(_THIS_DIR, "static")

app = FastAPI(title="skidlgen", version="0.2.0")


# --------------------------------------------------------------------------- #
# Request models
# --------------------------------------------------------------------------- #
class ComponentIn(BaseModel):
    lib_id: str
    ref: Optional[str] = None
    value: str = ""


# --------------------------------------------------------------------------- #
# Link structure (notes.py Update 2)
#
# A drawn wire is a rich "link" carrying every property connecting two blocks
# (5V/3V3/I2C/GPIO/resistance/...) plus any inline passives the engine inserts
# to make the connection work. These models mirror the frontend `makeLink`
# shape. Defaults are permissive so a link with only endpoints validates; the
# connection engine populates `connections`/`parts` later.
# --------------------------------------------------------------------------- #
class LinkPin(BaseModel):
    number: Optional[str] = None
    name: Optional[str] = None


class LinkConnection(BaseModel):
    id: Optional[int] = None
    kind: str = ""                      # power | ground | signal | bus | analog | ...
    label: str = ""                     # "5V", "3V3", "I2C", "GPIO", ...
    net: Optional[str] = None           # net name once the engine assigns one
    from_pin: Optional[LinkPin] = Field(default=None, alias="fromPin")
    to_pin: Optional[LinkPin] = Field(default=None, alias="toPin")
    properties: Dict[str, Any] = Field(default_factory=dict)

    class Config:
        populate_by_name = True


class LinkPart(BaseModel):
    id: Optional[int] = None
    role: str = ""                      # series | pullup | pulldown | bypass | termination | ...
    lib_id: str = ""
    value: str = ""
    ref: str = ""
    properties: Dict[str, Any] = Field(default_factory=dict)


class LinkMeta(BaseModel):
    auto_populated: bool = Field(default=False, alias="autoPopulated")
    notes: str = ""

    class Config:
        populate_by_name = True


class Link(BaseModel):
    id: Optional[int] = None
    from_: str = Field(alias="from")    # source component ref (or uid fallback)
    to: str                             # target component ref (or uid fallback)
    connections: List[LinkConnection] = Field(default_factory=list)
    parts: List[LinkPart] = Field(default_factory=list)
    meta: LinkMeta = Field(default_factory=LinkMeta)

    class Config:
        populate_by_name = True


class GenerateRequest(BaseModel):
    project_name: str = "untitled"
    components: List[ComponentIn]
    # Optional explicit connections: [ [[refA,pinA],[refB,pinB]], ... ]
    connections: Optional[List[Tuple[Tuple[str, str], Tuple[str, str]]]] = None
    # Block-level links from the node-graph UI: [ [fromId, toId], ... ].
    # Captured for the connection engine to resolve into pin-level nets later;
    # currently accepted and ignored by the build path.
    block_connections: Optional[List[Tuple[str, str]]] = None
    # Rich link objects from the node-graph UI (see Link). Each carries the
    # connections (5V/3V3/I2C/GPIO/...) and inline passives that make a wire
    # work. Captured for the connection engine to resolve into pin-level nets
    # later; currently accepted and not yet resolved by the build path.
    links: Optional[List[Link]] = None
    # Run the connection engine's auto_connect after placing parts.
    use_engine: bool = True


# --------------------------------------------------------------------------- #
# API
# --------------------------------------------------------------------------- #
@app.get("/api/libraries")
def get_libraries():
    return list_libraries()


@app.get("/api/libraries/{nickname}/symbols")
def get_symbols(nickname: str):
    symbols = list_symbols(nickname)
    if not symbols:
        raise HTTPException(404, f"library {nickname!r} not found or empty")
    return symbols


@app.get("/api/symbols/{nickname}/{name}")
def get_symbol_detail(nickname: str, name: str):
    sym = get_symbol(nickname, name)
    if sym is None:
        raise HTTPException(404, f"symbol {nickname}:{name} not found")
    return sym


@app.post("/api/generate")
def generate(req: GenerateRequest):
    if not req.components:
        raise HTTPException(400, "no components provided")

    components = [
        ComponentSpec(lib_id=c.lib_id, ref=c.ref, value=c.value) for c in req.components
    ]
    try:
        path, warnings = build_and_generate(
            project_name=req.project_name,
            components=components,
            connections=req.connections,
            use_engine=req.use_engine,
        )
    except ValueError as exc:
        raise HTTPException(400, str(exc))
    except Exception as exc:  # SKiDL part-not-found, etc.
        raise HTTPException(400, f"generation failed: {exc}")

    filename = os.path.basename(path)
    headers = {"Content-Disposition": f'attachment; filename="{filename}"'}
    if warnings:
        headers["X-skidl-warnings"] = "; ".join(warnings)[:900]
    return FileResponse(
        path,
        media_type="application/octet-stream",
        filename=filename,
        headers=headers,
    )


# --------------------------------------------------------------------------- #
# Frontend
# --------------------------------------------------------------------------- #
@app.get("/")
def root():
    index_html = os.path.join(_STATIC_DIR, "index.html")
    if not os.path.exists(index_html):
        return PlainTextResponse("Frontend not found. Expected server/static/index.html")
    return FileResponse(index_html)


app.mount("/static", StaticFiles(directory=_STATIC_DIR), name="static")
