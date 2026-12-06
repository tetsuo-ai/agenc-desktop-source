"""Pinned guest helper. Run after resumption with the mounted supplier file and order key."""
import errno
import hashlib
import hmac
from pathlib import Path
import sys

sample = Path(sys.argv[1])
with sample.open("rb") as source:
    contents = source.read()
try:
    with sample.open("r+b"):
        raise SystemExit("The supplier file is writable")
except OSError as failure:
    if failure.errno not in (errno.EROFS, errno.EACCES, errno.EPERM):
        raise
print("READ_ONLY", hmac.new(sys.argv[2].encode(), contents, hashlib.sha256).hexdigest())
