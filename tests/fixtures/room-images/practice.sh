#!/usr/bin/env bash
# Run the built app against the local release folder and a practice buyer.
set -euo pipefail
if [[ $# != 4 || -z ${DISPLAY:-} ]]; then
  echo "Supply the x86_64 base, prepared release folder, built practice wallet and evidence folder. X11 is required." >&2
  exit 2
fi
fixture=$(cd -- "$(dirname -- "$0")/../room-agent" && pwd)
project=$(cd -- "$fixture/../../.." && pwd)
base=$(realpath "$1")
release=$(realpath "$2")
wallet=$(realpath "$3")
mkdir -p "$4"
shots=$(realpath "$4")
work=$(mktemp -d)
profile=$(mktemp -d /var/tmp/room-image-XXXXXX)
trap 'rm -rf -- "$profile" "$work"' EXIT
build=$work/app
mkdir -p "$build" "$profile"/{home,runtime,tmp}
chmod 700 "$profile"/{home,runtime,tmp}
git -C "$project" ls-files -co --exclude-standard -z | rsync -a --from0 --files-from=- "$project/" "$build/"
ln -s "$project/node_modules" "$build/node_modules"
port=$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1])')
sed -e 's|https://api.anthropic.com|https://api.openai.com|' \
    -e 's|/v1/messages/count_tokens|/v1/responses/input_tokens|g;s|/v1/messages|/v1/responses|g' \
    -e "s|39186|$port|" "$fixture/practice-transport.ts" >"$build/src/main/market/jobRoom/connected/upstream.ts"
npm --prefix "$build" run build:job-room >"$shots/proof-room-build.log" 2>&1
npm --prefix "$build" run build >"$shots/proof-desktop-build.log" 2>&1
runtime=$(command -v node)
env -i HOME="$profile/home" XDG_RUNTIME_DIR="$profile/runtime" TMPDIR="$profile/tmp" \
  PATH="$(dirname "$runtime"):/usr/bin:/bin" USER="$(id -un)" LOGNAME="$(id -un)" \
  SHELL=/bin/bash DISPLAY="$DISPLAY" XDG_CURRENT_DESKTOP=GNOME LANG=C.UTF-8 \
  dbus-run-session -- bash -ec '
    printf "%s" practice-only | gnome-keyring-daemon --unlock --components=secrets >/dev/null
    exec node "$1/practice.mjs" "${@:2}"
  ' bash "$fixture" "$profile" "$build" "$base" "$wallet" "$shots" --download-codex "$port" "$release"
