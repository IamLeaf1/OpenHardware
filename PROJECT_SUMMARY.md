# skidlgen — AI-ready KiCad schematic builder

A Python tool that takes a set of components, lets a connection engine decide
which pins connect, and writes a `.kicad_sch` file that opens in KiCad —
**fully placed and routed**. Circuit description, electrical-rule checking, and
schematic generation are all powered by [SKiDL](https://devbisme.github.io/skidl/);
a thin package (`skidlgen/`) wraps it with a small, AI-friendly API and a web
component picker.

This doc is a context snapshot so the project can be picked back up later.

---

## What it is

Three parts:

1. **Component picker** — browse any KiCad symbol library (`.kicad_sym`), inspect
   pins/metadata, drag parts onto a canvas. Web UI in `server/`; library reading
   in `skidlgen/library_index.py` (via SKiDL's `SchLib`).
2. **Connection engine** — decides which pins connect. The *logic* is a stub
   (`skidlgen/engine.py`) to be filled in; what's built is the path to express
   connections (SKiDL `Net` / `+=`) and validate them (`ERC()`).
3. **Generator** — instantiates SKiDL `Part`s, applies connections, runs ERC, and
   calls SKiDL's `generate_schematic()` to emit a complete `.kicad_sch`
   (`skidlgen/builder.py`).

---

## Core design decisions (the "why")

- **SKiDL as the backend, not a hand-rolled writer.** SKiDL is mature: it owns the
  circuit model, the connection syntax (`+=`, `&`/`|` networks), electrical-rule
  checking, KiCad library loading, and the actual schematic placement + routing.
- **Full placed + routed schematics.** Output comes from `generate_schematic()`,
  which places symbols and draws wires. (This replaced an earlier label-only,
  no-routing approach — see "History".)
- **Thin wrapper, AI-friendly API.** `skidlgen` exposes `build_and_generate(...)`
  taking a component list + a flat connection list — exactly the shape an LLM or
  rules pass produces. Hallucinated refs/pins are skipped + reported, and `ERC()`
  runs before the file is written.
- **One cohesive package.** `config` (shared SKiDL setup), `builder`, `engine`
  (the plug-in point), and `library_index` live together so the engine doesn't
  depend on the web server.
- **File-format target: whatever the installed KiCad emits.** SKiDL 2.2.3 with
  KiCad 9 writes `version 20230409`, `generator "skidl"`. KiCad migrates files
  forward, so it opens in newer KiCad too.

---

## Project structure

```
kicad-ai-schematic/
├── skidlgen/                 SKiDL-backed core package
│   ├── config.py             shared SKiDL setup (tool + library search paths)
│   ├── builder.py            build_and_generate() + apply_connection_list()
│   ├── engine.py             auto_connect()  ◄── THE FILE TO EDIT: netlist logic (stub)
│   └── library_index.py      browse .kicad_sym via SchLib (picker API)
├── server/                   web picker
│   ├── app.py                FastAPI: list libs / get symbols / POST generate
│   └── static/               drag-and-drop UI (index.html, app.js, style.css)
├── examples/
│   ├── blinky.py             end-to-end demo using the skidlgen API
│   └── blinky_skidl.py       same circuit in raw SKiDL (the AI target format)
├── tests/
│   ├── conftest.py
│   └── test_skidlgen.py      builder + library browse + connection validation
├── libs/demo.kicad_sym       4 demo parts: R, C, LED, 8-pin MCU (MCU8)
├── output/                   generated .kicad_sch files land here
├── requirements.txt          skidl, fastapi, uvicorn, httpx
└── run.py                    launches the picker at http://127.0.0.1:8000
```

---

## The API

### Package API (what the picker and examples use)

```python
from skidlgen import ComponentSpec, build_and_generate

path, warnings = build_and_generate(
    project_name="blinky",
    components=[
        ComponentSpec("demo:MCU8", ref="U1", value="MCU8"),
        ComponentSpec("demo:R",    ref="R1", value="330"),
        ComponentSpec("demo:LED",  ref="D1", value="RED"),
    ],
    connections=[                      # ((refA, pinA), (refB, pinB)); pin by name or number
        (("U1", "IO0"), ("R1", "1")),
        (("R1", "2"),  ("D1", "A")),
    ],
    use_engine=True,                   # also run engine.auto_connect (power rails)
)
# -> ("output/blinky.kicad_sch", [<ERC/placement warnings>])
```

Key surface:
- `build_and_generate(project_name, components, connections=None, use_engine=True, output_dir=None) -> (path, warnings)`
- `apply_connection_list(parts_by_ref, connections) -> warnings` (safe-apply, skips unknown)
- `auto_connect(parts, power_rails=...)` — the engine stub
- `list_libraries()`, `list_symbols(nickname)`, `get_symbol(nickname, name)` — picker browse
- `configure_skidl(extra_lib_dirs=None)` — shared setup; `LIBS_DIR`, `OUTPUT_DIR`

### Raw SKiDL (the AI target format)

```python
from skidl import Part, Net, ERC, generate_schematic

mcu = Part("demo", "MCU8"); res = Part("demo", "R", value="330")
gnd = Net("GND"); gnd += mcu["GND"]
mcu["IO0"] += res[1]
ERC(); generate_schematic(filepath="output/", top_name="blinky_skidl")
```

---

## Web API (FastAPI, `server/app.py`)

- `GET  /api/libraries` → `[{nickname, symbol_count}]`
- `GET  /api/libraries/{nickname}/symbols` → `[{lib_id, name, pin_count, description}]`
- `GET  /api/symbols/{nickname}/{name}` → `{lib_id, description, datasheet, default_value, pins:[{number,name,type}]}`
- `POST /api/generate` → builds + returns a downloadable `.kicad_sch`
  (body: `{project_name, components:[{lib_id,ref,value}], connections?, use_engine}`;
  warnings returned in the `X-skidl-warnings` header)

---

## Where the logic goes

`skidlgen/engine.py` is the stub to fill in. `auto_connect(parts)` currently does
something deliberately trivial (ties same-named power rails like VCC/GND together)
just so the pipeline produces output. Replace its body with real rules / templates
/ LLM calls — the job there is only to *call* SKiDL's connection syntax based on
whatever decisions get made.

For LLM-driven flows, prefer emitting a flat connection list and passing it via
`build_and_generate(..., connections=...)`: unknown refs/pins are skipped and
reported, and `ERC()` validates the circuit before the schematic is written.

Planned approaches, roughly by effort: (1) rule/template — a table of known
sub-circuits per part, instantiate + name-match rails; (2) LLM-assisted — feed
component list + pin names/types, get back connections, validate, apply;
(3) constraint solving over pin electrical types (SKiDL exposes pin functions).

---

## Running it

```bash
pip install -r requirements.txt

# point at real KiCad libraries (optional; the demo lib always works)
set KICAD_SYMBOL_DIR=C:\Program Files\KiCad\9.0\share\kicad\symbols   # Windows

# code path:
python examples/blinky.py          # writes output/blinky.kicad_sch
python examples/blinky_skidl.py    # raw-SKiDL variant

# web picker:
python run.py                      # http://127.0.0.1:8000

# tests:
pytest -q
```

---

## Requirements / environment

- **Python 3.9+** (developed on 3.12).
- **SKiDL 2.2.3** (`pip install -r requirements.txt`).
- **A local KiCad install is required** for schematic generation — SKiDL's
  `generate_schematic()` uses KiCad's symbol libraries and placement/routing.
  Tested with **KiCad 9.0** (8.0 also present). The bundled demo lib works without
  setting `KICAD_SYMBOL_DIR`.
- Web extras use **plain `uvicorn`** (not `uvicorn[standard]`) to avoid compiling
  `httptools` on Windows.

---

## Validation status

The generated `blinky.kicad_sch` is checked, not just eyeballed:

- Parses cleanly with **`kicad-cli sch export netlist`** (exit 0); generator id is
  `skidl`, format `version 20230409`.
- Exported netlist has the correct nets: `VCC` (U1.1, C1.1), `GND` (U1.2, C1.2,
  D1.K), `Net-(U1-IO0)` (U1.3, R1.1), `Net-(D1-A)` (R1.2, D1.1). Remaining MCU
  pins are correctly reported as unconnected.
- The schematic is fully placed and routed (wires present, not just labels).
- Web API exercised end-to-end: list libraries (223 with KiCad libs), list
  symbols, symbol detail, POST generate (returns a valid downloadable file).
- **6/6 pytest tests pass**: library browse (demo has 4 symbols, MCU8 has 8 pins),
  connection-list validation (unknown ref/pin skipped + reported), and full build
  with kicad-cli net validation.

Demo circuit (blinky): 8-pin MCU + 100 nF decoupling cap across supply + LED
driven from a GPIO through a 330 Ω resistor to ground.

---

## Known limitations / notes

- **KiCad is a hard runtime dependency** for generation (the project's earlier
  "pure stdlib, no install" property is gone — an intentional trade for SKiDL's
  full pipeline).
- **SKiDL writes stray files in the working directory**: `*.log` and `*.erc`
  (e.g. `blinky.log`, `blinky_skidl.erc`) plus a `lib_pickle_dir/` cache. These are
  SKiDL's ERC/log outputs; safe to delete and good candidates for `.gitignore`.
- **`uvicorn[standard]`** won't install here without a C toolchain; use plain
  `uvicorn`.
- The connection engine is a **placeholder** — the real netlist logic is the main
  remaining work.

---

## History (schemai → SKiDL)

The project originally shipped a hand-rolled, dependency-free generator named
`schemai` that emitted label-based schematics with **no routing** (connectivity
expressed as net labels stamped exactly on pin coordinates). It was fully replaced
by SKiDL to get complete wired schematics, ERC, buses/hierarchy, and the KiCad
library ecosystem. Summary of the swap:

| Aspect | Old (`schemai`) | New (`skidlgen` + SKiDL) |
| --- | --- | --- |
| Output | labels on pins, no routing | full placed + routed schematic |
| Connection model | union-find over pins (`connect_to`) | SKiDL `Net` / `+=` |
| File writer | hand-rolled S-expressions | SKiDL `generate_schematic()` |
| Validation | manual geometric checks | SKiDL `ERC()` + `kicad-cli` |
| Dependencies | pure stdlib core | SKiDL + a local KiCad install |

---

## Next step

The natural focus is `skidlgen/engine.py`. Two concrete starting points: a
template-table structure (`dict` of part → known sub-circuit to instantiate) or an
LLM prompt + validation flow (generate connections → `build_and_generate(...,
connections=...)` → ERC → write). `examples/blinky_skidl.py` shows the exact SKiDL
syntax a model should emit.
