"""Key derivation for the known-identity list (scripts/dive/build_brand_indicators.py)."""
import importlib.util
import pathlib
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("build_brand_indicators", ROOT / "scripts/dive/build_brand_indicators.py")
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)


class KeyDerivationTests(unittest.TestCase):
    def test_label_key_strips_corporate_suffixes(self):
        self.assertEqual(mod.keys_for("Exampleco Inc.", None), ["exampleco"])

    def test_related_host_label_is_kept(self):
        # A host that extends or shortens the label key names the same identity.
        self.assertEqual(mod.keys_for("Fictional Motor Company", "fictional.example"), ["fictionalmotor", "fictional"])
        self.assertEqual(mod.keys_for("Fictional", "fictionalglobal.example"), ["fictional", "fictionalglobal"])

    def test_unrelated_host_label_is_dropped(self):
        # "about", "global", "open" and similar host labels name a page, not the identity.
        for host in ("about.fictional", "global.fictional.example", "open.fictional.example", "shop.fictional.example"):
            self.assertEqual(mod.keys_for("Fictional", host), ["fictional"], host)

    def test_short_host_label_is_dropped(self):
        self.assertEqual(mod.keys_for("Fictional Broadcasting", "fic.example"), ["fictionalbroadcasting"])

    def test_no_label_key_and_no_related_host_gives_no_keys(self):
        self.assertEqual(mod.keys_for("X", "unrelated.example"), [])


if __name__ == "__main__":
    unittest.main()
