"""Hand the job's finished files to the host.

Run in the room as the job's own user when the agent has finished. It prints
the files in /work/outbox (or, when that is empty, the pictures the agent
made) in a framing the host reads strictly (files.ts, `readExport`):

    JOBROOM-EXPORT 1
    FILE <name> <bytes>
    <base64, 76 characters a line>
    END
    SKIP <name> <reason>
    DONE

A delivery carries at most 8 files of at most 256 KB each. A picture that is
larger is saved again smaller: decoded here, inside the room, and written out
fresh, which also drops anything hidden in the original file. Nothing here is
trusted by the host: whatever this prints, the host checks every name, size
and kind again and takes nothing else from it.
"""
import base64
import io
import os
import re
import stat
import sys

LIMIT = 256 * 1024
MAX_FILES = 8
OUTBOX = "/work/outbox"
PICTURES = "/work/pictures"
NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")
PICTURE_KINDS = {"png", "jpg", "jpeg", "webp", "gif"}
OTHER_KINDS = {"pdf", "zip", "txt", "md", "csv", "json"}


def plain_files(folder: str) -> list[str]:
    """Regular files directly in `folder`: no links, no folders, no odd names."""
    try:
        entries = sorted(os.scandir(folder), key=lambda entry: entry.name)
    except OSError:
        return []
    return [entry.name for entry in entries]


def fitted_picture(data: bytes, kind: str) -> tuple[str, bytes] | None:
    """The picture as a fresh file under the limit: (kind, bytes), or None."""
    from PIL import Image

    Image.MAX_IMAGE_PIXELS = 40_000_000
    try:
        picture = Image.open(io.BytesIO(data))
        picture.load()
    except Exception:
        return None
    if kind == "gif" and getattr(picture, "is_animated", False):
        # A moving picture is passed on as it is when it fits; it cannot be
        # made smaller here without losing the movement.
        return ("gif", data) if len(data) <= LIMIT else None
    if picture.mode not in ("RGB", "RGBA"):
        picture = picture.convert("RGBA" if "A" in picture.getbands() or "transparency" in picture.info else "RGB")

    def saved(image, fmt: str, **options) -> bytes:
        out = io.BytesIO()
        image.save(out, fmt, **options)
        return out.getvalue()

    if kind == "png":
        exact = saved(picture, "PNG", optimize=True)
        if len(exact) <= LIMIT:
            return "png", exact
    current = picture
    for _ in range(8):
        for quality in (90, 80, 70, 60):
            smaller = saved(current, "WEBP", quality=quality, method=6)
            if len(smaller) <= LIMIT:
                return "webp", smaller
        width, height = current.size
        if min(width, height) < 64:
            return None
        current = current.resize((max(1, int(width * 0.8)), max(1, int(height * 0.8))), Image.LANCZOS)
    return None


def main() -> int:
    names = plain_files(OUTBOX)
    folder = OUTBOX
    if not names:
        names, folder = plain_files(PICTURES), PICTURES
    print("JOBROOM-EXPORT 1")
    sent = 0
    for name in names:
        if not NAME.match(name) or ".." in name or "." not in name:
            print("SKIP - bad-name")
            continue
        stem, kind = name.rsplit(".", 1)
        kind = kind.lower()
        if kind not in PICTURE_KINDS and kind not in OTHER_KINDS:
            print(f"SKIP {name} kind-not-carried")
            continue
        if sent >= MAX_FILES:
            print(f"SKIP {name} too-many-files")
            continue
        try:
            descriptor = os.open(os.path.join(folder, name), os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
            if not stat.S_ISREG(os.fstat(descriptor).st_mode):
                os.close(descriptor)
                print(f"SKIP {name} not-regular")
                continue
            with os.fdopen(descriptor, "rb") as source:
                data = source.read(64 * 1024 * 1024 + 1)
        except OSError:
            print(f"SKIP {name} unreadable")
            continue
        if not data or len(data) > 64 * 1024 * 1024:
            print(f"SKIP {name} empty-or-huge")
            continue
        if kind in PICTURE_KINDS:
            fitted = fitted_picture(data, kind)
            if fitted is None:
                print(f"SKIP {name} not-a-picture-that-fits")
                continue
            name, data = f"{stem}.{fitted[0]}", fitted[1]
        elif len(data) > LIMIT:
            print(f"SKIP {name} larger-than-256-kb")
            continue
        print(f"FILE {name} {len(data)}")
        encoded = base64.b64encode(data).decode("ascii")
        for start in range(0, len(encoded), 76):
            print(encoded[start : start + 76])
        print("END")
        sent += 1
    print("DONE")
    return 0


if __name__ == "__main__":
    sys.exit(main())
