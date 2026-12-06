"""Pack a Hermes source release, standalone CPython and its frozen ACP dependencies."""
import argparse
import hashlib
import os
from pathlib import Path
import tarfile

SOURCE = "7e828086c549fc2d90c16795daf416a81a8180d8a52b5d4a29656f7a2ba8f827"
PACKAGES = set("agent tools hermes_cli gateway tui_gateway cron acp_adapter plugins providers hermes_platform hermes_agent pm utils".split())


def clean(info, name):
    info.name = name
    info.uid = info.gid = info.mtime = 0
    info.uname = info.gname = ""
    info.mode = 0o755 if info.isdir() or info.mode & 0o111 else 0o644
    info.pax_headers = {}
    return info


def bundle(source, runtime, deps, output):
    with source.open("rb") as f:
        if hashlib.file_digest(f, "sha256").hexdigest() != SOURCE:
            raise ValueError("Unexpected Hermes source release.")
    with tarfile.open(output, "w", dereference=False) as target:
        with tarfile.open(source) as src:
            for info in sorted(src.getmembers(), key=lambda i: i.name):
                path = Path(*Path(info.name).parts[1:])
                if not path.parts or not (path.parts[0] in PACKAGES or len(path.parts) == 1 and
                    (path.suffix == ".py" or path.name in ("LICENSE", "pyproject.toml"))):
                    continue
                if info.isfile():
                    body = src.extractfile(info)
                    target.addfile(clean(info, "src/" + str(path)), body)
        for prefix, folder in [("runtime", runtime), ("lib", deps)]:
            for file in sorted(folder.rglob("*")):
                path = file.relative_to(folder)
                if ("__pycache__" in path.parts or file.suffix == ".pyc" or file.name in
                    (".lock", "uv_cache.json", "direct_url.json", "RECORD", ".gitignore", ".git") or
                    prefix == "lib" and path.parts[0] == "bin"):
                    continue
                if file.is_symlink():
                    link = os.readlink(file)
                    if os.path.isabs(link) or not file.resolve().is_relative_to(folder.resolve()):
                        raise ValueError("Unexpected link in the Python runtime.")
                if file.is_file() or file.is_symlink():
                    name = prefix + "/" + str(path)
                    info = clean(target.gettarinfo(str(file), arcname=name), name)
                    if info.isfile():
                        with file.open("rb") as body:
                            target.addfile(info, body)
                    else:
                        target.addfile(info)


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    for name in ("source", "runtime", "deps", "output"):
        p.add_argument(name, type=Path)
    args = p.parse_args()
    bundle(args.source, args.runtime, args.deps, args.output)
