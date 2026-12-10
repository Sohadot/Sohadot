"""Runs private test files that live outside the repository.

Assertions about individual sale records are not kept in this public
repository. When SOHADOT_PRIVATE_EVIDENCE_DIR is set, every
tests/private_test_*.py file in that directory is loaded and run with the
other tests; otherwise nothing is loaded and nothing is reported as passed.
"""
import os
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))
import private_evidence  # noqa: E402


def load_tests(loader, standard_tests, pattern):
    suite = unittest.TestSuite()
    base = private_evidence.base()
    if base is None or not (base / "tests").is_dir():
        return suite
    os.environ.setdefault("SOHADOT_REPO_ROOT", str(ROOT))
    sys.path.insert(0, str(base / "tests"))
    for path in sorted((base / "tests").glob("private_test_*.py")):
        suite.addTests(loader.loadTestsFromName(path.stem))
    return suite
