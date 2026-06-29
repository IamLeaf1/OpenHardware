"""Launch the component picker web app.

    python run.py            # serves http://127.0.0.1:8000

Add the real KiCad symbol libraries via KICAD_SYMBOL_DIR (the demo lib always
works without it):

    # Windows
    set KICAD_SYMBOL_DIR=C:\Program Files\KiCad\9.0\share\kicad\symbols
    # Linux
    KICAD_SYMBOL_DIR=/usr/share/kicad/symbols python run.py

Requires the dependencies:  pip install -r requirements.txt
(plus a local KiCad install, used by SKiDL's schematic generator).
"""

import os
import uvicorn

if __name__ == "__main__":
    host = os.environ.get("HOST", "127.0.0.1")
    port = int(os.environ.get("PORT", "8000"))
    print(f"skidlgen picker -> http://{host}:{port}")
    uvicorn.run("server.app:app", host=host, port=port, reload=False)
