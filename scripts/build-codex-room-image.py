"""Add the official Codex 0.173.0 MUSL executable to a verified v4 room."""
import argparse
from pathlib import Path
import runpy
import shutil
import tarfile
import tempfile

builder = runpy.run_path(str(Path(__file__).with_name("build-agent-room-image.py")))
# github.com/openai/codex release rust-v0.173.0: codex-<arch>-unknown-linux-musl.tar.gz and the executable in it.
CODEX = {"x86_64": "fd23df981d9e8453e0ce40dd40017ea0d171bc46d78e47dde3ce793ee31d9d63",
         "aarch64": "873b852e63cd9f3b0fb7da3f7429c74ab5fd8a5b0fb84f8d227f517da031415a"}
ARCHIVES = {"x86_64": "9f2e6e3cc1979d74c262aab702db9c1140d3c7480594e7bc02955544ccd24619",
            "aarch64": "a85c2cbc13783d191e1828c2474e86099a6d9350dddff42aa5fd88b6d07c39cc"}


def build_codex(base, source, dest, arch):
    if source.name.endswith((".tar.gz", ".tgz")):
        dest.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=dest.parent) as stage:
            archive = Path(stage) / "release.tgz"
            shutil.copyfile(source, archive)
            if builder["digest"](archive) != ARCHIVES[arch]:
                raise ValueError("The Codex archive differs from the official release pin.")
            with tarfile.open(archive, "r:gz") as release:
                member = release.getmember(f"codex-{arch}-unknown-linux-musl")
                if not member.isfile():
                    raise ValueError("The Codex release is missing its executable.")
                binary = Path(stage) / "codex"
                with release.extractfile(member) as data, binary.open("xb") as out:
                    shutil.copyfileobj(data, out)
            builder["build"](base, binary, dest, arch, CODEX[arch], codex=True)
    else:
        builder["build"](base, source, dest, arch, CODEX[arch], codex=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("base", type=Path)
    parser.add_argument("source", type=Path, help="Official MUSL archive or extracted executable")
    parser.add_argument("dest", type=Path)
    parser.add_argument("arch", choices=CODEX)
    args = parser.parse_args()
    build_codex(args.base, args.source, args.dest, args.arch)
