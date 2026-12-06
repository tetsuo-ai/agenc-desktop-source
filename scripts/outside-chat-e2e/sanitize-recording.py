#!/usr/bin/env python3
"""Makes a recorded CLI stream safe to keep as a test fixture.

Drops account lines (Claude Code's initialize answer, Codex's account and rate
limit notices), replaces the recording's project folder with /work/project,
the home folder with /home/user, and any email address with user@example.com.

Usage: python3 -I sanitize-recording.py <in.jsonl> <out.jsonl> <project-folder>
"""
import json
import re
import sys

src, dst, project = sys.argv[1], sys.argv[2], sys.argv[3].rstrip("/")
home = re.match(r"^(/home/[^/]+|/Users/[^/]+)", project)
EMAIL = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")
out = []
for raw in open(src, encoding="utf-8"):
    line = raw.strip()
    if not line:
        continue
    try:
        message = json.loads(line)
    except ValueError:
        continue
    method = message.get("method") if isinstance(message, dict) else None
    if isinstance(method, str) and (method.startswith("account/") or method == "remoteControl/status/changed"):
        continue
    if isinstance(message, dict) and message.get("type") == "control_response":
        continue
    text = json.dumps(message, ensure_ascii=False, separators=(",", ":"))
    text = text.replace(project, "/work/project")
    if home:
        text = text.replace(home.group(1), "/home/user")
    text = EMAIL.sub("user@example.com", text)
    if home:
        # The account name also appears inside folder slugs ("-home-<name>-...").
        name = home.group(1).rsplit("/", 1)[1]
        text = re.sub(rf"(?<![A-Za-z0-9]){re.escape(name)}(?![A-Za-z0-9])", "user", text)
    out.append(text)
with open(dst, "w", encoding="utf-8") as handle:
    handle.write("\n".join(out) + "\n")
print(f"{len(out)} lines -> {dst}")
