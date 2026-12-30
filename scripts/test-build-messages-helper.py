"""Small offline inventory checks. No SDK code, git or Cargo is executed."""
from pathlib import Path
import json
import runpy
import tempfile
import unittest
from unittest.mock import patch

builder = runpy.run_path(str(Path(__file__).with_name("build-messages-helper.py")))
inventory = builder["inventory"]
server = "5" * 40
source = f"git+https://github.com/tetsuo-ai/agenc-relay-server.git?rev={server}#{server}"


class Inventory(unittest.TestCase):
    def setUp(self):
        packages = [
            {"id": "cli", "name": "agenc-relay-cli", "version": "1", "source": None},
            {"id": "relay", "name": "agenc-relay-types", "version": "1", "source": source},
            {"id": "dep", "name": "abc", "version": "2", "source": "registry+https://github.com/rust-lang/crates.io-index"},
            {"id": "unused", "name": "dev", "version": "1", "source": None},
        ]
        self.metadata = {"packages": packages, "workspace_members": ["cli"]}
        self.events = [{"reason": "compiler-artifact", "package_id": p} for p in ("relay", "cli", "dep", "dep")]

    def test_only_built_packages_sorted_once(self):
        for events in [self.events, self.events[::-1]]:
            self.assertEqual([p["id"] for p in inventory(self.metadata, events, server)], ["dep", "cli", "relay"])

    def test_missing_and_unapproved_sources_stop_the_build(self):
        for key in ["unknown", "unused"]:
            with self.assertRaises(ValueError):
                inventory(self.metadata, self.events + [{"reason": "compiler-artifact", "package_id": key}], server)
        with self.assertRaises(ValueError):
            inventory(self.metadata, self.events, "6" * 40)

    def test_inventory_includes_text_and_stops_on_empty_license(self):
        with tempfile.TemporaryDirectory(dir=builder["ROOT"]) as tmp:
            sdk = Path(tmp)
            (sdk / "LICENSE-APACHE").write_text("Apache fixture")
            text = sdk / "LICENSE"
            text.write_text("test text")
            package = {**self.metadata["packages"][2], "manifest_path": str(sdk / "Cargo.toml"), "license": "MIT"}
            source_pin = {"commit": "a" * 40, "serverCommit": server}
            with patch("importlib.util.module_from_spec") as module:
                module.return_value.license_files.return_value = [text]
                with patch("importlib.util.spec_from_file_location"):
                    def generate():
                        return builder["notices"](sdk, [package], "linux-x64", source_pin)

                    output = generate()
                    self.assertIn(b"abc 2   MIT", output)
                    self.assertIn(b"test text", output)
                    self.assertEqual(generate(), output)
                    text.write_text("  ")
                    with self.assertRaises(ValueError):
                        generate()

    def test_vendored_package_has_its_own_notices(self):
        with tempfile.TemporaryDirectory(dir=builder["ROOT"]) as tmp:
            sdk = Path(tmp)
            (sdk / "LICENSE-APACHE").write_text("Apache fixture")
            package = sdk / "vendor" / "opaque-ke-4.0.1"
            package.mkdir(parents=True)
            (package / "LICENSE-APACHE").write_text("vendored Apache fixture")
            (package / "LICENSE-MIT").write_text("vendored MIT fixture")
            pin = {"commit": "a" * 40, "serverCommit": server}
            record = {"name": "opaque-ke", "version": "4.0.1", "source": source,
                      "manifest_path": str(package / "Cargo.toml"), "license": "Apache-2.0 OR MIT"}
            with patch("importlib.util.module_from_spec"), patch("importlib.util.spec_from_file_location"):
                text = builder["notices"](sdk, [record], "linux-x64", pin)
                self.assertIn(b"vendored MIT fixture", text)
                self.assertIn(b"vendored Apache fixture", text)
                with self.assertRaises(ValueError):
                    builder["notices"](sdk, [{**record, "name": "other"}], "linux-x64", pin)

    def test_source_pins_match_local_snapshot_when_supplied(self):
        root = builder["ROOT"].parent
        sdk = root / "agenc-relay-sdk"
        if not (root / "agenc-relay-sdk.head").is_file():
            self.skipTest("snapshot metadata absent")
        pin = json.loads(builder["PIN"].read_bytes())["source"]
        head = (root / "agenc-relay-sdk.head").read_text().strip()
        self.assertEqual(pin["serverCommit"], (root / "agenc-relay-server.head").read_text().strip())
        outputs = {"--show-toplevel": str(sdk), "HEAD": head, "--ignored": ""}
        builder["verify_source"](sdk, pin, lambda *args: outputs[args[-1]])


if __name__ == "__main__":
    unittest.main()
