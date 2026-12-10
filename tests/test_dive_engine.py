"""Runs the DIVE V3 Node test suite (tests/dive) inside the Python test run,
so every CI job that runs `python -m unittest discover -s tests` also runs it."""
import importlib.util
import re
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
_spec = importlib.util.spec_from_file_location("disclosures_v3", ROOT / "scripts" / "validate_valuation_disclosures.py")
disclosures = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(disclosures)


@unittest.skipIf(shutil.which("node") is None, "node is required for the DIVE engine tests")
class DiveEngineNodeTests(unittest.TestCase):
    def test_node_suite(self):
        files = sorted(str(p) for p in [*(ROOT / "tests" / "dive").glob("*.test.mjs"), *(ROOT / "workers" / "dive-lookup").glob("*.test.mjs")])
        self.assertTrue(files, "no DIVE tests found")
        proc = subprocess.run(["node", "--test", *files], cwd=ROOT, capture_output=True, text=True, timeout=600)
        self.assertEqual(proc.returncode, 0, proc.stdout[-6000:] + proc.stderr[-3000:])

    @unittest.skipUnless(os.environ.get("SOHADOT_PRIVATE_EVIDENCE_DIR"), "the reference package is private sales evidence; runs in the private check")
    def test_reference_package_is_current(self):
        proc = subprocess.run(["python3", "scripts/dive/build_reference_package.py", "--check"], cwd=ROOT, capture_output=True, text=True)
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)


class DivePublicationGates(unittest.TestCase):
    def test_calibration_cannot_be_activated_without_validation(self):
        cal = json.loads((ROOT / "data" / "dive" / "calibration.json").read_text())
        errors = []
        disclosures.check_calibration(errors, cal)
        self.assertEqual(errors, [], "the shipped calibration must pass the gate")
        cal["status"] = "ACTIVE"
        disclosures.check_calibration(errors, cal)
        joined = "\n".join(errors)
        self.assertIn("ACCEPTED validation report", joined)
        self.assertIn("unset thresholds", joined)
        self.assertIn("FROZEN holdout", joined)

    def test_validator_rejects_ui_without_disclosures(self):
        original = disclosures.DIVE_UI_PATH
        text = original.read_text(encoding="utf-8")
        bad_text = (text.replace("Nothing is sent until you press the button.", "")
                        .replace("${esc(DISCLOSURE.experimental)}", "")
                    + "\nwindow.history.replaceState(null, '', '?domain=x');\n")
        with tempfile.TemporaryDirectory() as tmp:
            bad = Path(tmp) / "ui.js"
            bad.write_text(bad_text, encoding="utf-8")
            disclosures.DIVE_UI_PATH = bad
            errors = []
            try:
                disclosures.check_dive_ui(errors)
            finally:
                disclosures.DIVE_UI_PATH = original
        joined = "\n".join(errors)
        self.assertIn("Nothing is sent until you press the button.", joined)
        self.assertIn("before the value dimensions", joined)
        self.assertIn("page address", joined)

    def test_page_loads_v3_engine_and_not_legacy_scripts(self):
        page = (ROOT / "valuation.html").read_text(encoding="utf-8")
        self.assertIn('<script type="module" src="/js/dive/ui.js', page)
        self.assertNotIn('src="/js/valuation-engine.js', page)
        self.assertNotIn('src="/js/valuation-ui.js', page)

    def test_every_dive_runtime_file_is_published(self):
        manifest = json.loads((ROOT / "deploy" / "pages-manifest.json").read_text())
        listed = set(manifest["javascript"]) | set(manifest["runtime_data"])
        files = [p.relative_to(ROOT).as_posix() for p in [*(ROOT / "js" / "dive").glob("*.js"), *(ROOT / "data" / "dive").rglob("*")] if p.is_file()]
        # A file deliberately withheld must be named in "exclude" with a note; it may not just be omitted.
        withheld = set(manifest["exclude"]) & set(manifest.get("exclusion_notes", {}))
        missing = sorted(f for f in files if f not in listed and f not in withheld)
        self.assertEqual(missing, [], "DIVE runtime files missing from the Pages manifest")
        self.assertIn("workers/**", manifest["exclude"])

    def test_no_dive_module_reads_ownership_data(self):
        for path in (ROOT / "js" / "dive").glob("*.js"):
            text = path.read_text(encoding="utf-8")
            for needle in ("portfolio.html", "asset-meanings", "valuation_keywords", "rare_words", "lexical_words"):
                self.assertNotIn(needle, text, f"{path.name} references {needle}")


if __name__ == "__main__":
    unittest.main()


class WorkflowPrivilegeTests(unittest.TestCase):
    """No workflow may approve or merge pull requests or push to the default branch."""

    WORKFLOWS = sorted((ROOT / ".github" / "workflows").glob("*.yml"))

    def test_no_workflow_approves_or_merges(self):
        forbidden = [r"/reviews\b", r"gh pr (review|merge)", r"/merge\b", r"auto_merge", r"event=APPROVE", r"pull-requests:\s*admin"]
        for wf in self.WORKFLOWS:
            text = wf.read_text(encoding="utf-8")
            for pattern in forbidden:
                self.assertIsNone(re.search(pattern, text), f"{wf.name} matches {pattern}")

    def test_no_workflow_pushes_to_main(self):
        for wf in self.WORKFLOWS:
            for line in wf.read_text(encoding="utf-8").splitlines():
                if "git push" in line:
                    self.assertNotRegex(line, r"\b(main|master)\b|HEAD:refs/heads/(main|master)|origin\s*$", f"{wf.name}: {line.strip()}")

    def test_no_workflow_regenerates_sales_records_into_the_repository(self):
        # The weekly 2.x comps regeneration was retired with the sales files: no workflow may
        # rebuild or commit sales records into this public repository.
        self.assertFalse((ROOT / ".github" / "workflows" / "update-valuation.yml").exists())
        for wf in self.WORKFLOWS:
            text = wf.read_text(encoding="utf-8")
            self.assertNotIn("generate_valuation_data.py", text, wf.name)
            self.assertNotRegex(text, r"git add[^\n]*(valuation_comps|approved-comps|transactions\.v1)", wf.name)
