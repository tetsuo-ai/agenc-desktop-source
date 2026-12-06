"""Build a sealed ACP room from the Desktop base and pinned Linux releases."""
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
GUEST = builder.GUEST.parent / "acp"
PINS = json.loads((builder.ROOT / "packaging/job-room-acp/binaries.json").read_text())


def build(base, binaries, dest, arch, observe=None):
    def populate(agent):
        # The file exporter boots without a model disk and reads as the command user.
        init = agent / "job-init"
        anchor = "run_command() {\n"
        export = """  if [ "$(cat /run/command)" = 'exec python3 -I /usr/local/lib/jobroom/export.py' ]; then
    setsid prlimit --nproc=256:256 --nofile=1024:1024 --core=0:0 \
      setpriv --reuid=1002 --regid=1002 --clear-groups --no-new-privs \
      --inh-caps=-all --ambient-caps=-all --bounding-set=-all \
      timeout --signal=KILL "$limit" /usr/bin/python3 -I /usr/local/lib/jobroom/export.py < /dev/null 8>&- 9>&-
    return $?
  fi
"""
        init.write_text(init.read_text().replace(anchor, anchor + export))

        for name in ("run.py", "start.py", "hermes-cli.py", "toolroom.py", "tool.py"):
            shutil.copyfile(GUEST / name, agent / name)
        shutil.copyfile(builder.GUEST / "run.py", agent / "base.py")
        shutil.copyfile(builder.GUEST / "init", agent / "init")
        for name, pin in PINS[arch].items():
            copy = agent / name
            shutil.copyfile(binaries / name, copy)
            if builder.digest(copy) != pin:
                raise ValueError("The agent differs from its release pin: " + name)
            if name == "hermes.tar":
                with tarfile.open(copy) as archive:
                    archive.extractall(agent / "hermes", filter="data")
                copy.unlink()
            else:
                copy.chmod(0o755)
        (agent / "init").chmod(0o755)
        if observe is not None:
            observe(agent)
    # SquashFS records the modes of new directories, including implicit tar parents.
    # Use release modes even when a seller builds under a private umask.
    previous = os.umask(0o022)
    try:
        builder.build(base, None, dest, arch, None, populate=populate)
    finally:
        os.umask(previous)


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    for key in ("base", "binaries", "destination"):
        p.add_argument(key, type=Path)
    p.add_argument("arch", choices=PINS)
    a = p.parse_args()
    build(a.base, a.binaries, a.destination, a.arch)
