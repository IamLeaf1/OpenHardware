"""Shared test fixtures/paths for the skidlgen suite."""

import os
import sys

# Make the project root importable so `import skidlgen` works under pytest.
_PROJECT_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if _PROJECT_ROOT not in sys.path:
    sys.path.insert(0, _PROJECT_ROOT)
