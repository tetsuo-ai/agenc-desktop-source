#!/usr/bin/env bash
# call.sh <ws url> <method> <json params>: one owner Market call in the renderer.
exec timeout "${CALL_TIMEOUT:-120}" node "$(dirname "$0")/cdp.mjs" "$1" "window.agenc.marketCall($(printf '%s' "$2" | node -e 'process.stdin.on("data",d=>process.stdout.write(JSON.stringify(String(d))))'),$3)"
