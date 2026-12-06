#!/usr/bin/env bash
# Exercise a copy of the built app with a local provider and a fresh sandbox wallet.
set -euo pipefail
if [[ $# -lt 3 || $# -gt 5 || ( $# == 5 && "$5" != "--plan" ) || -z "${DISPLAY:-}" ]]; then
  echo "Run with an X11 display and three paths: the Linux v4 room, the built wallet CLI and an evidence folder." >&2
  exit 2
fi
fixture=$(cd -- "$(dirname -- "$0")" && pwd)
project=$(cd -- "$fixture/../../.." && pwd)
base=$(realpath "$1")
wallet=$(realpath "$2")
codex_binary=${4:-}
proof_options=()
mkdir -p "$3"
shots=$(realpath "$3")
work=$(mktemp -d "${AGENC_PROOF_TMPDIR:-${TMPDIR:-/tmp}}/agenc-agent-proof-XXXXXX")
build="$work/app"
assets="$work/assets"
# A short physical profile path keeps both Linux sockets within sun_path.
profile=$(mktemp -d "${AGENC_PROFILE_TMPDIR:-/var/tmp}/agenc-paid-profile-XXXXXX")
trap 'rm -rf -- "$work" "$profile"' EXIT
mkdir -p "$build" "$assets" "$profile/home" "$profile/runtime" "$profile/tmp"
chmod 700 "$profile/home" "$profile/runtime" "$profile/tmp"
git -C "$project" ls-files -z | rsync -a --from0 --files-from=- "$project/" "$build/"
ln -s "$project/node_modules" "$build/node_modules"
cp --reflink=auto "$base/manifest.json" "$base/vmlinuz" "$base/rootfs.squashfs" "$assets/"
if [[ -n "$codex_binary" ]]; then
  python3 "$fixture/../codex-room/image.py" "$base" "$codex_binary" "$assets/codex" >"$shots/practice-image-build.log"
  cp "$assets/codex/manifest.json" "$build/packaging/job-room-codex/x86_64.json"
  sed -e 's|https://api.anthropic.com|https://api.openai.com|' \
    -e 's|/v1/messages/count_tokens|/v1/responses/input_tokens|g;s|/v1/messages|/v1/responses|g' \
    -e 's|"/v1/responses/input_tokens"\]|"/v1/responses/input_tokens", "/v1/models"]|' \
    "$fixture/practice-transport.ts" >"$build/src/main/market/jobRoom/connected/upstream.ts"
  if [[ ${5:-} == --plan ]]; then
    # The plan's model and catalog go to the official ChatGPT Codex routes, here to the stand-in.
    sed -e 's|https://api.anthropic.com|https://chatgpt.com|' \
      -e 's|\["/v1/messages", "/v1/messages/count_tokens"\]|["/backend-api/codex/responses", "/backend-api/codex/models"]|' \
      "$fixture/practice-transport.ts" >"$build/src/main/market/jobRoom/connected/upstream.ts"
  fi
  proof_options=(--codex)
  if [[ ${5:-} == --plan ]]; then
    # The house buyer posts a larger practice reward to cover the plan's two calls.
    wallet_dir=$(dirname "$(dirname "$wallet")")
    mkdir -p "$work/plan-wallet"
    cp -a "$wallet_dir/dist" "$wallet_dir/package.json" "$work/plan-wallet/"
    ln -s "$(realpath "$wallet_dir/../../node_modules")" "$work/plan-wallet/node_modules"
    wallet="$work/plan-wallet/dist/cli.js"
    python3 - "$wallet" <<'PYTHON'
from pathlib import Path
import sys
path = Path(sys.argv[1])
data = path.read_text()
old = "rewardLamports: PRACTICE_OPEN_JOB_REWARD"
assert data.count(old) == 1
# The larger reward also attracts the house workers. Only the test seller takes this job.
assert data.count("await practice.workOnce();") == 1
path.write_text(data.replace(old, "rewardLamports: 60000000n").replace("await practice.workOnce();", ""))
PYTHON
    proof_options=(--codex-plan)
  fi
else
  python3 "$fixture/image.py" "$base" "$assets/claude-code" >"$shots/practice-image-build.log"
  cp "$assets/claude-code/manifest.json" "$build/packaging/job-room-agent/x86_64.json"
  cp "$fixture/practice-transport.ts" "$build/src/main/market/jobRoom/connected/upstream.ts"
  # "--claude-expired": the seller's own Claude Code login is expired and is renewed through the official binary.
  if [[ -n "${PRACTICE_EXTRA:-}" ]]; then proof_options+=("$PRACTICE_EXTRA"); fi
fi
npm --prefix "$build" run build:job-room >"$shots/practice-room-build.log" 2>&1
npm --prefix "$build" run build >"$shots/practice-build.log" 2>&1
runtime=$(command -v node)
env -i HOME="$profile/home" XDG_RUNTIME_DIR="$profile/runtime" TMPDIR="$profile/tmp" PRACTICE_CLAUDE_BIN="${PRACTICE_CLAUDE_BIN:-claude}" \
  PATH="$(dirname "$runtime"):/usr/bin:/bin" USER="$(id -un)" LOGNAME="$(id -un)" \
  SHELL=/bin/bash DISPLAY="$DISPLAY" XDG_CURRENT_DESKTOP=GNOME LANG=C.UTF-8 \
  dbus-run-session -- bash -ec '
    printf "%s" practice-only | gnome-keyring-daemon --unlock --components=secrets >/dev/null
    exec node "$1/practice.mjs" "${@:2}"
  ' bash "$fixture" "$profile" "$build" "$assets" "$wallet" "$shots" "${proof_options[@]}"
