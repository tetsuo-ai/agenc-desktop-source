"""Exercise the installed helper without pkexec, apt, or an installed AgenC package."""
import base64
import hashlib
from importlib.machinery import SourceFileLoader
from importlib.util import module_from_spec, spec_from_loader
import json
import os
from pathlib import Path
import stat
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import yaml

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey


script = Path(__file__).resolve().parents[1] / "build/linux/install-update"
loader = SourceFileLoader("deb_helper", str(script))
helper = module_from_spec(spec_from_loader(loader.name, loader))
loader.exec_module(helper)


def b64(data):
    return base64.b64encode(data).decode("ascii")


class DebUpdateTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.deb = self.root / "download.deb"
        self.key = Ed25519PrivateKey.generate()
        public = self.key.public_key().public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)
        self.source = {"signingPublicKey": b64(public), "feeds": {"linux-x64-deb": {"channel": "latest-deb"}}}
        self.version = "1.0.0-test.2"
        self.filename = f"AgenC-{self.version}-linux-amd64.deb"

    def proof(self, data, *, key=None, channel="latest-deb-linux.yml"):
        # Include CRLF and a comment. The signature covers the bytes on the wire.
        raw = ("# channel file\n" + yaml.safe_dump(data, sort_keys=False)).replace("\n", "\r\n").encode()
        sig = (key or self.key).sign(f"agenc-desktop-update-v1\n{channel}\n".encode() + raw)
        return b64(raw), b64(sig)

    def manifest(self, payload):
        return {"version": self.version, "files": [
            {"url": self.filename, "size": len(payload), "sha512": b64(hashlib.sha512(payload).digest())}]}

    def test_only_the_installed_key_and_deb_channel_can_authorize(self):
        manifest = self.manifest(b"fixture")
        raw, sig = self.proof(manifest)
        with patch.object(helper, "release_source", return_value=self.source), patch.object(helper, "output") as dpkg:
            for proof in [
                (b64(base64.b64decode(raw) + b" "), sig),
                (raw, ""), ("!" * len(raw), sig), (b64(bytes(65537)), sig),
                self.proof(manifest, key=Ed25519PrivateKey.generate()),
                self.proof(manifest, channel="latest-linux.yml"),
            ]:
                with self.assertRaises(helper.Refusal) as refused:
                    helper.install(self.deb, *proof)
                self.assertEqual(refused.exception.code, 11)
            dpkg.assert_not_called()
            self.assertEqual(helper.verified_release(raw, sig), (
                "1.0.0~test.2", "amd64", 7, hashlib.sha512(b"fixture").digest()))

    def test_rejects_ambiguous_or_incomplete_signed_metadata(self):
        manifest = self.manifest(b"fixture")
        entry = manifest["files"][0]
        bad_entries = [[], [entry, entry], [{**entry, "url": self.filename.replace("amd64", "arm64")}],
                       [{**entry, "url": self.filename.replace(self.version, "2.0.0")}],
                       [{**entry, "size": 0}], [{**entry, "sha512": "invalid"}],
                       [{k: v for k, v in entry.items() if k != "size"}]]
        with patch.object(helper, "release_source", return_value=self.source):
            for files in bad_entries:
                with self.subTest(files=files), self.assertRaises(helper.Refusal):
                    helper.verified_release(*self.proof({**manifest, "files": files}))
            for bad in [{"version": "bad"}, {"path": "other.deb"}, {"sha512": "other"}]:
                with self.subTest(bad=bad), self.assertRaises(helper.Refusal):
                    helper.verified_release(*self.proof({**manifest, **bad}))

    def test_key_file_and_ancestors_must_be_protected(self):
        path = self.root / "source.json"
        path.write_text(json.dumps(self.source))
        # Model dpkg ownership for this unprivileged test. Keep file opening and parsing intact.
        def info(uid, mode):
            return os.stat_result((mode, 0, 0, 1, uid, 0, 0, 0, 0, 0))

        with patch.object(helper, "UPDATE_SOURCE", path), patch.object(Path, "lstat") as parent:
            parent.return_value = info(0, stat.S_IFDIR | 0o755)
            for uid, mode in [(0, 0o644), (1, 0o644), (0, 0o664), (0, 0o646)]:
                with patch.object(os, "fstat", return_value=info(uid, stat.S_IFREG | mode)):
                    if uid == 0 and mode == 0o644:
                        self.assertEqual(helper.release_source(), self.source)
                    else:
                        with self.assertRaises(ValueError):
                            helper.release_source()
            for uid, mode in [(1, stat.S_IFDIR | 0o755), (0, stat.S_IFDIR | 0o775), (0, stat.S_IFLNK | 0o777)]:
                parent.return_value = info(uid, mode)
                with self.assertRaises(ValueError):
                    helper.release_source()
            parent.return_value = info(0, stat.S_IFDIR | 0o755)
            path.unlink()
            self.deb.write_text(json.dumps(self.source))
            path.symlink_to(self.deb)
            with self.assertRaises(OSError):
                helper.release_source()

    def test_package_copy_rejects_substitution_truncation_trailing_bytes_and_links(self):
        dest = self.root / "private.deb"
        content = b"fixture"
        for other in (b"changed", content[:-1], content + b"x"):
            self.deb.write_bytes(other)
            with self.assertRaises(helper.Refusal):
                helper.copy_verified_package(self.deb, dest, len(content), hashlib.sha512(content).digest())
            dest.unlink(missing_ok=True)
        self.deb.unlink()
        dest.write_bytes(content)
        self.deb.symlink_to(dest)
        with self.assertRaises(helper.Refusal):
            helper.copy_verified_package(self.deb, self.root / "copy", len(content), hashlib.sha512(content).digest())

    def test_install_checks_signed_architecture_package_identity_and_version_before_apt(self):
        package = self.root / "package"
        (package / "DEBIAN").mkdir(parents=True)
        control = package / "DEBIAN/control"
        system_run = subprocess.run
        tempdir = tempfile.TemporaryDirectory
        current = "0.9.9"
        native_arch = "amd64"
        installs = []

        def run(args, **kwargs):
            nonlocal current
            if args[0] == "dpkg-query":
                return subprocess.CompletedProcess(args, 0, stdout=f"install ok installed {current}")
            if list(args) == ["dpkg", "--print-architecture"]:
                return subprocess.CompletedProcess(args, 0, stdout=native_arch)
            if args[0] == "apt-get":
                copy = args[-1]
                self.assertIn("--no-remove", args)
                self.assertNotEqual(copy, self.deb)
                self.assertEqual(copy.read_bytes(), self.deb.read_bytes())
                installs.append(copy)
                current = "1.0.0~test.2"
                return subprocess.CompletedProcess(args, 0)
            self.assertIn(args[0], ("dpkg", "dpkg-deb"))
            return system_run(args, **kwargs)

        with patch.object(helper, "release_source", return_value=self.source), patch.object(subprocess, "run", side_effect=run), \
                patch.object(tempfile, "TemporaryDirectory", side_effect=lambda **kw: tempdir(dir=self.root)):
            for name, version, arch in (("other", "1.0.0~test.2", "amd64"), ("agenc-desktop", "1.0.1", "amd64"),
                                        ("agenc-desktop", "1.0.0~test.2", "arm64"), ("agenc-desktop", "1.0.0~test.2", "amd64")):
                control.write_text(f"Package: {name}\nVersion: {version}\nArchitecture: {arch}\n"
                                   "Maintainer: Test <test@example.invalid>\nDescription: Empty test package\n")
                system_run(["dpkg-deb", "--build", "--root-owner-group", package, self.deb], check=True, stdout=subprocess.DEVNULL)
                proof = self.proof(self.manifest(self.deb.read_bytes()))
                if (name, version, arch) != ("agenc-desktop", "1.0.0~test.2", "amd64"):
                    with self.assertRaises(helper.Refusal) as refused:
                        helper.install(self.deb, *proof)
                    self.assertEqual(refused.exception.code, 12)
                    self.assertFalse(installs)
            native_arch = "arm64"
            with self.assertRaises(helper.Refusal):
                helper.install(self.deb, *proof)
            self.assertFalse(installs)
            native_arch = "amd64"
            helper.install(self.deb, *proof)
            self.assertEqual(len(installs), 1)
            self.assertFalse(installs[0].exists())
            for current in ("1.0.0~test.2", "2.0.0"):
                helper.install(self.deb, *proof)
                self.assertEqual(len(installs), 1)

    def test_cli_rejects_legacy_arguments_and_requires_root(self):
        with patch.object(helper, "install") as install, patch.object(os, "geteuid", return_value=1000):
            for args in ([str(self.deb), "7", "a" * 128, "1.0.0"], ["relative.deb", "m", "s"],
                         ["/bad\npath", "m", "s"], [str(self.deb), "m", "s"]):
                with self.assertRaises(helper.Refusal) as refused:
                    helper.main(args)
                self.assertEqual(refused.exception.code, 10)
            install.assert_not_called()


if __name__ == "__main__":
    unittest.main()
