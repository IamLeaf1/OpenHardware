# skidlgen — AI-ready KiCad schematic builder

Pick KiCad components, decide how their pins connect, and generate a
`.kicad_sch` file you can open in KiCad — **fully placed and routed**.

The circuit description, electrical-rule checking (ERC), and schematic
generation are all powered by [**SKiDL**](https://devbisme.github.io/skidl/).
A thin package (`skidlgen/`) wraps SKiDL with a small, AI-friendly API and a web
component picker, and is the plug-in point for an automatic connection engine.

---

## Requirements

- **Python 3.9+**
- **SKiDL** (`pip install -r requirements.txt`)
- **A local KiCad install** (tested with **KiCad 9.0**). SKiDL's
  `generate_schematic()` uses KiCad's symbol libraries and placement/routing, so
  KiCad must be installed. The bundled demo library works without configuring
  anything else.

```bash
pip install -r requirements.txt
```

Point at the real KiCad symbol libraries with `KICAD_SYMBOL_DIR` (optional — the
demo lib always works):

```bash
# Windows
set KICAD_SYMBOL_DIR=C:\Program Files\KiCad\9.0\share\kicad\symbols
# Linux
export KICAD_SYMBOL_DIR=/usr/share/kicad/symbols
```

---

## Architecture

```
                 ┌──────────────────────────────────────────────────────────┐
                 │                       skidlgen (package)                   │
  WEB PICKER     │                                                            │
  server/        │   library_index.py     engine.py          builder.py       │
  ┌──────────┐   │   ┌────────────┐       ┌────────────┐     ┌─────────────┐  │
  │ index.html│  │   │ browse      │       │ auto_connect│     │ build_and_   │ │
  │ app.js    │──┼──►│ .kicad_sym  │       │ (YOU EDIT)  │ ──► │ generate()   │─┼─► .kicad_sch
  │ style.css │  │   │ via SchLib  │       │ power-rail  │     │ Part/Net/ERC │ │   (placed +
  └──────────┘   │   └────────────┘       │ stub        │     │ + SKiDL      │ │    routed)
       ▲         │          ▲             └────────────┘     │ generate_    │ │
       │ JSON    │          │                                │ schematic()  │ │
  server/app.py  │          │                                └─────────────┘ │
  (FastAPI)      │   libs/demo.kicad_sym  (+ real KiCad libs via              │
                 │   KICAD_SYMBOL_DIR)            config.py (shared setup)     │
                 └──────────────────────────────────────────────────────────┘

  CODE PATH:  examples/blinky.py  ─►  skidlgen.build_and_generate()  ─►  .kicad_sch
  AI PATH:    your model  ─►  connections / SKiDL  ─►  engine.auto_connect / builder
```

1. **Component picker** (`server/` + `skidlgen/library_index.py`): browse any
   KiCad `.kicad_sym` library, inspect each part's pins, drag parts onto the
   canvas. Libraries are read lazily through SKiDL's `SchLib`.

2. **Connection engine** (`skidlgen/engine.py`): `auto_connect(parts)` decides
   which pins connect. The shipped version is a placeholder that ties same-named
   power rails together — **this is where your rules / AI go.**

3. **Generator** (`skidlgen/builder.py`): `build_and_generate(...)` instantiates
   SKiDL `Part`s, applies connections, runs `ERC()`, and calls SKiDL's
   `generate_schematic()` to write a complete `.kicad_sch`.

### Layout

```
kicad-ai-schematic/
├── skidlgen/                 SKiDL-backed core package
│   ├── config.py             shared SKiDL setup (tool + library search paths)
│   ├── builder.py            build_and_generate() + apply_connection_list()
│   ├── engine.py             auto_connect()  ← WRITE YOUR LOGIC HERE
│   └── library_index.py      browse .kicad_sym via SchLib (picker API)
├── server/                   FastAPI picker
│   ├── app.py
│   └── static/               index.html, app.js, style.css
├── libs/demo.kicad_sym       demo parts (R, C, LED, MCU8) so it runs offline
├── examples/blinky.py        end-to-end demo using the skidlgen API
├── output/                   generated .kicad_sch files land here
├── requirements.txt
└── run.py                    launches the picker
```

---

## Quick start

### Code path

```bash
python examples/blinky.py        # writes output/blinky.kicad_sch
```

```python
from skidlgen import ComponentSpec, build_and_generate

path, warnings = build_and_generate(
    project_name="blinky",
    components=[
        ComponentSpec("demo:MCU8", ref="U1", value="MCU8"),
        ComponentSpec("demo:C",   ref="C1", value="100nF"),
        ComponentSpec("demo:LED", ref="D1", value="RED"),
        ComponentSpec("demo:R",   ref="R1", value="330"),
    ],
    connections=[
        (("U1", "VCC"), ("C1", "1")),
        (("U1", "GND"), ("C1", "2")),
        (("U1", "GND"), ("D1", "K")),
        (("U1", "IO0"), ("R1", "1")),
        (("R1", "2"),  ("D1", "A")),
    ],
    use_engine=True,
)
print(path, warnings)
```

Open `output/blinky.kicad_sch` in KiCad — the four parts are placed and wired.

### Web picker

```bash
python run.py                    # http://127.0.0.1:8000
```

Drag parts from the sidebar onto the canvas, set values, hit
**Download .kicad_sch**. The connection engine decides the nets (toggle "run
connection engine").

---

## Where you plug in your logic

Open **`skidlgen/engine.py`**. `auto_connect(parts)` currently only ties
same-named power rails together. Replace it with your real netlist logic using
SKiDL's syntax:

```python
mcu["IO0"] += res[1]            # connect two pins
gnd = Net("GND"); gnd += p1, p2 # name a net, drop pins on it
```

If your logic (or an LLM) produces a flat connection list, apply it safely with
`build_and_generate(..., connections=[((refA, pinA), (refB, pinB)), ...])` —
unknown refs/pins are skipped and reported, and `ERC()` runs before the file is
written so electrical mistakes are caught early.
