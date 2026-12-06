"""Unpack what the host handed in for this command.

Run by job-init as root, before the job's command, on the read-only inbox
disk. The disk is written by the host (room.ts, `inboxImage`): one sector
`JOBINBOX1 <count>`, then for each file one sector `<name> <bytes>` and the
file itself, padded to whole sectors. The files are put in a folder only
root can write; job-init then copies them into the job's work folder as the
job's own user, so nothing here ever follows a path the job chose.
"""
import hashlib
import json
import os
import re
import sys

SECTOR = 512
NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")
MAX_FILES = 16
MAX_BYTES = 64 * 1024 * 1024


def words(sector: bytes) -> list[str]:
    return sector.split(b"\0", 1)[0].decode("ascii").split()


def main(device: str, folder: str) -> int:
    with open(device, "rb", buffering=0) as disk:
        head = words(disk.read(SECTOR))
        manifest = None
        if len(head) == 3 and head[0] == "JOBPRIVATE1" and head[2].isdigit():
            size = int(head[2])
            if not 0 < size <= 16384:
                return 1
            manifest = json.loads(disk.read(-(-size // SECTOR) * SECTOR)[:size])
            if not isinstance(manifest, dict):
                return 1
        elif len(head) != 2 or head[0] != "JOBINBOX1":
            return 1
        if not head[1].isdigit():
            return 1
        count = int(head[1])
        if not 0 < count <= MAX_FILES:
            return 1
        names = set()
        total = 0
        for _ in range(count):
            record = words(disk.read(SECTOR))
            if len(record) != 2 or not NAME.match(record[0]) or not record[1].isdigit():
                return 1
            name, size = record[0], int(record[1])
            total += size
            if name.lower() in names or ".." in name or total > MAX_BYTES:
                return 1
            names.add(name.lower())
            if not 0 < size <= MAX_BYTES:
                return 1
            padded = -(-size // SECTOR) * SECTOR
            data = b""
            while len(data) < padded:
                chunk = disk.read(padded - len(data))
                if not chunk:
                    return 1
                data += chunk
            target = os.open(
                os.path.join(folder, name),
                os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW,
                0o644,
            )
            with os.fdopen(target, "wb") as out:
                out.write(data[:size])
    if manifest is not None:
        verify_private(folder, manifest)
    return 0


def verify_private(folder: str, manifest: dict) -> None:
    receipt, files = manifest["receipt"], manifest["files"]
    if not 1 <= len(files) <= 8 or not re.fullmatch(r"[a-f0-9]{64}", receipt["room"]):
        raise ValueError("invalid private input manifest")
    if not isinstance(receipt["version"], int) or receipt["version"] < 1:
        raise ValueError("invalid input version")
    if sorted(os.listdir(folder)) != sorted(f[0] for f in files):
        raise ValueError("input set changed")
    for name, size, digest in files:
        if not NAME.fullmatch(name) or ".." in name or not 0 < size <= 262144:
            raise ValueError("invalid input")
        with open(os.path.join(folder, name), "rb") as handle:
            data = handle.read(262145)
        if len(data) != size or hashlib.sha256(data).hexdigest() != digest:
            raise ValueError("input verification failed")
        os.chmod(os.path.join(folder, name), 0o444)
    value = ["agenc.private-bundle.v1", manifest["salt"], receipt["version"], hashlib.sha256(b"").hexdigest(), files]
    if "outputs" in manifest:
        value.append(manifest["outputs"])
    if "processing" in manifest:
        value.append(manifest["processing"])
    digest = hashlib.sha256(json.dumps(value, separators=(",", ":"), ensure_ascii=False).encode()).hexdigest()
    if digest != receipt["manifest"] or digest != receipt["commitment"]:
        raise ValueError("wrong private input version")
    # Only opaque identifiers go to the root-only status channel.
    print(f'imported {receipt["room"]} {digest} {receipt["version"]}')


if __name__ == "__main__":
    sys.exit(main(sys.argv[1], sys.argv[2]))
