#!/usr/bin/env bash
# Run one native connected job with practice money and a local provider.
set -euo pipefail
if [[ $# != 6 || -z ${DISPLAY:-} || ! $1 =~ ^(grok|opencode|hermes|antigravity|pi-opencode-go)$ ]]; then
  echo "Supply agent, base image, observed image, built wallet CLI, evidence folder and port." >&2
  exit 2
fi
fixture=$(cd -- "$(dirname -- "$0")" && pwd)
project=$(cd -- "$fixture/../../.." && pwd)
id=$1
image=acp
if [[ "$id" == pi-opencode-go ]]; then image=pi; fi
base=$(realpath "$2")
observed=$(realpath "$3")
wallet=$(realpath "$4")
mkdir -p "$5"
shots=$(realpath "$5")
port=$6
scratch=$(realpath "${TMPDIR:-/tmp}")
socket="$scratch/room-XXXXXX/fresh/profile/market-jobs/.room-host.sock"
wallet_socket="$scratch/room-XXXXXX/fresh/tmp/agenc-desktop-wallet-$(id -u)/00000000000000000000.sock"
if (( ${#socket} >= 108 || ${#wallet_socket} > 100 )); then
  scratch=/var/tmp
fi
work=$(mktemp -d "$scratch/room-XXXXXX")
trap 'rm -rf -- "$work"' EXIT
build=$work/app
profile=$work/fresh
mkdir -p "$build" "$work/assets/$image" "$profile/home" "$profile/tmp" "$profile/runtime" "$work/wallet/dist"
chmod 700 "$profile"/{home,tmp,runtime}
git -C "$project" ls-files -co --exclude-standard -z | rsync -a --from0 --files-from=- "$project/" "$build/"
ln -s "$project/node_modules" "$build/node_modules"
for name in rootfs.squashfs vmlinuz manifest.json; do
  cp --reflink=auto "$base/$name" "$work/assets/"
  cp --reflink=auto "$observed/$name" "$work/assets/$image/"
done
cp "$observed/manifest.json" "$build/packaging/job-room-$image/x86_64.json"
package=$(dirname "$(dirname "$wallet")")
repo=$(cd "$package/../.." && pwd)
cp -a --reflink=auto "$package/dist/." "$work/wallet/dist/"
cp "$package/package.json" "$work/wallet/"
ln -s "$repo/node_modules" "$work/node_modules"
ln -s "$repo/packages/sdk-ts/testing-assets" "$work/wallet/testing-assets"
python3 "$fixture/stage-practice.py" "$build" "$work/wallet/dist/cli.js" "$shots" "$port" "$id"
npm --prefix "$build" run build:job-room >"$shots/room-build.log" 2>&1
npm --prefix "$build" run build >"$shots/build.log" 2>&1
runtime=$(command -v node)
env -i HOME="$profile/home" XDG_RUNTIME_DIR="$profile/runtime" TMPDIR="$profile/tmp" \
 PATH="$(dirname "$runtime"):/usr/bin:/usr/sbin:/bin" USER="$(id -un)" LOGNAME="$(id -un)" \
 SHELL=/bin/bash DISPLAY="$DISPLAY" XDG_CURRENT_DESKTOP=GNOME LANG=C.UTF-8 \
 dbus-run-session -- bash -ec '
   printf "%s" practice-only | gnome-keyring-daemon --unlock --components=secrets >/dev/null
   exec node "$1/../room-agent/practice.mjs" "$2" "$3" "$4" "$5" "$6" "--$9" "$7" "$8"
 ' bash "$fixture" "$profile" "$build" "$work/assets" "$work/wallet/dist/cli.js" "$shots" "$id" "$port" "$image"
