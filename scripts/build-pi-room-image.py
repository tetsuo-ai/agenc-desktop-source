"""Build the Pi room from the pinned base and the upstream Pi release archive."""
import argparse
import importlib.util
import json
import os
from pathlib import Path
import shutil
import sys
import tarfile

sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("builder", Path(__file__).with_name("build-agent-room-image.py"))
builder = importlib.util.module_from_spec(spec)
spec.loader.exec_module(builder)
PINS = json.loads((builder.ROOT / "packaging/job-room-pi/binaries.json").read_text())
GUEST = builder.GUEST.parent / "pi"


def build(base, archive, dest, arch, observe=None):
    pin = PINS[arch]

    def populate(agent):
        copy = agent / "release.tar.gz"
        shutil.copyfile(archive, copy)
        if builder.digest(copy) != pin["archive"]:
            raise ValueError("The Pi archive differs from its release pin.")
        with tarfile.open(copy) as release:
            for name in ("pi", "package.json", "theme/dark.json", "theme/light.json"):
                entry = release.getmember("pi/" + name)
                if not entry.isfile():
                    raise ValueError("Invalid Pi release member.")
                out = agent / name
                out.parent.mkdir(exist_ok=True)
                with release.extractfile(entry) as data, out.open("xb") as target:
                    shutil.copyfileobj(data, target)
        copy.unlink()
        if builder.digest(agent / "pi") != pin["binary"]:
            raise ValueError("The Pi executable differs from its release pin.")
        for name in ("run.py", "start.py", "room-tool.mjs"):
            shutil.copyfile(GUEST / name, agent / name)
        for name in ("toolroom.py", "tool.py"):
            shutil.copyfile(builder.GUEST.parent / "acp" / name, agent / name)
        shutil.copyfile(builder.GUEST / "run.py", agent / "base.py")
        shutil.copyfile(builder.GUEST.parent / "acp/run.py", agent / "gateway.py")
        shutil.copyfile(builder.GUEST / "init", agent / "init")
        for name in ("pi", "init"):
            (agent / name).chmod(0o755)
        if observe:
            observe(agent)

    previous = os.umask(0o022)
    try:
        builder.build(base, None, dest, arch, None, populate=populate)
    finally:
        os.umask(previous)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for key in ("base", "archive", "destination"):
        parser.add_argument(key, type=Path)
    parser.add_argument("arch", choices=("x86_64", "aarch64"))
    args = parser.parse_args()
    build(args.base, args.archive, args.destination, args.arch)
