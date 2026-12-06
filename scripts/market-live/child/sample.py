"""Supplier fixture entry for the production room rehearsal and each practice hire."""
import secrets
from pathlib import Path

Path("/work/outbox/sample.txt").write_text(secrets.token_hex(32) + "\n", encoding="ascii")
print("Delivered sample.txt.")
