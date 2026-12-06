#!/bin/bash
# Refresh just the guest programs in a verified production image. fakeroot
# preserves the numeric ownership and devices of either architecture.
set -euo pipefail
if [[ $# != 4 ]]; then echo "usage: rebuild-guest.sh <base-image-dir> <previous-pin> <guest-source-dir> <output-dir>" >&2; exit 2; fi
base=$(realpath "$1")
pin=$(realpath "$2")
guest=$(realpath "$3")
mkdir -p "$4"
out=$(realpath "$4")
kernel=$(jq -er .kernel.file "$pin")
for part in kernel rootfs; do
  file=$(jq -er ".$part.file" "$pin")
  digest=$(jq -er ".$part.sha256" "$pin")
  (cd "$base" && echo "$digest  $file" | sha256sum -c -)
done
stage=$(mktemp -d "$out/.rebuild-XXXXXXXX")
trap 'rm -rf "$stage"' EXIT
fakeroot -- bash -eu -o pipefail -c '
  unsquashfs -no-progress -processors 2 -d "$1/root" "$2/rootfs.squashfs"
  install -o 0 -g 0 -m 0755 "$3/job-init" "$1/root/job-init"
  install -o 0 -g 0 -m 0644 "$3/inbox.py" "$3/export.py" "$1/root/usr/local/lib/jobroom/"
  mksquashfs "$1/root" "$1/rootfs.squashfs" -comp zstd -Xcompression-level 15 -processors 2 -noappend -quiet -no-progress -all-time 0 -mkfs-time 0
' -- "$stage" "$base" "$guest"
cp "$base/$kernel" "$stage/$kernel"
jq --arg sha "$(sha256sum "$stage/rootfs.squashfs" | cut -d" " -f1)" --argjson bytes "$(stat -c %s "$stage/rootfs.squashfs")" \
  '.version = 4 | .rootfs.sha256 = $sha | .rootfs.bytes = $bytes' "$pin" > "$stage/manifest.json"
mv "$stage/$kernel" "$stage/rootfs.squashfs" "$stage/manifest.json" "$out/"
