#!/usr/bin/env bash
# stop.sh <work dir>: end the fixture's Desktop and model by their recorded PIDs.
for f in desktop model; do [ -f "$1/$f.pid" ] && kill "$(cat "$1/$f.pid")" 2>/dev/null; done; true
