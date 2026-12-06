import hashlib
import io
import tarfile
from unittest.mock import patch
import runpy
import tempfile
import unittest
from pathlib import Path


builder = runpy.run_path(str(Path(__file__).resolve().parents[3] / "scripts/build-codex-room-image.py"))


class ImagePins(unittest.TestCase):
    def test_archive_pin_is_checked_before_extraction_on_both_architectures(self):
        with tempfile.TemporaryDirectory() as work:
            root = Path(work)
            archive = root / "codex.tar.gz"
            archive.write_bytes(b"test archive")
            for arch in ("aarch64", "x86_64"):
                with self.subTest(arch=arch), self.assertRaisesRegex(ValueError, "archive differs"):
                    builder["build_codex"](root, archive, root / "image", arch)
                self.assertFalse((root / "image").exists())

    def test_only_the_private_verified_copy_is_opened_as_an_archive(self):
        with tempfile.TemporaryDirectory() as work:
            root = Path(work)
            source = root / "fixture.tgz"
            payload = b"ordinary pinned fixture"
            with tarfile.open(source, "w:gz") as archive:
                member = tarfile.TarInfo("codex-x86_64-unknown-linux-musl")
                member.size = len(payload)
                archive.addfile(member, io.BytesIO(payload))
            verified = []
            def digest(candidate):
                self.assertNotEqual(candidate, source)
                verified.append(candidate)
                return hashlib.sha256(candidate.read_bytes()).hexdigest()
            original_open = tarfile.open
            def open_verified(filename, *args, **kwargs):
                self.assertIn(filename, verified)
                self.assertEqual(filename.parent.stat().st_mode & 0o777, 0o700)
                return original_open(filename, *args, **kwargs)
            def built(base, binary, dest, arch, pin, **kwargs):
                self.assertEqual(binary.read_bytes(), payload)
            with patch.dict(builder["ARCHIVES"], x86_64=hashlib.sha256(source.read_bytes()).hexdigest()), \
                 patch.dict(builder["builder"], digest=digest, build=built), patch.object(tarfile, "open", open_verified):
                builder["build_codex"](root, source, root / "image", "x86_64")

    def test_an_unverified_base_cannot_produce_an_image(self):
        with tempfile.TemporaryDirectory() as work:
            root = Path(work)
            (root / "rootfs.squashfs").write_bytes(b"wrong base")
            dest = root / "image"
            with self.assertRaisesRegex(ValueError, "base image differs"):
                builder["build_codex"](root, root / "codex", dest, "x86_64")
            self.assertFalse((dest / "manifest.json").exists())


if __name__ == "__main__":
    unittest.main()
