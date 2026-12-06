#!/bin/bash
# Builds what a job's virtual computer boots from: a Linux kernel and a
# read-only system image with Python (with Pillow, NumPy, Matplotlib and
# pandas for pictures, charts and tables) and the usual Unix tools.
#
#   scripts/build-job-room-image.sh <output-dir>
#
# The output directory then holds vmlinuz, rootfs.squashfs and manifest.json
# (their sizes and SHA-256). The job room refuses to start from files that do
# not match the manifest.
#
# Needs, as an ordinary user: docker, mksquashfs (squashfs-tools 4.5 or
# newer), apt-get and dpkg-deb (for Ubuntu's signed kernel package). Nothing
# here runs as root on the host.
set -euo pipefail
umask 022

OUT="${1:?usage: build-job-room-image.sh <output-dir>}"
HERE="$(cd "$(dirname "$0")" && pwd)"
GUEST="$HERE/../src/main/market/jobRoom/guest"
VERSION="4"
# Debian 12 "bookworm", slim, pinned by content.
BASE_IMAGE="debian@sha256:7b140f374b289a7c2befc338f42ebe6441b7ea838a042bbd5acbfca6ec875818"
# The kernel is the distribution's own signed build; any recent one with
# virtio and squashfs built in works. Default: the one this host runs.
KERNEL_PACKAGE="${JOB_ROOM_KERNEL_PACKAGE:-linux-image-$(uname -r)}"

mkdir -p "$OUT"
OUT="$(cd "$OUT" && pwd)"
WORK="$(mktemp -d "$OUT/.build-XXXXXX")"
trap 'rm -rf "$WORK"' EXIT

echo "== kernel: $KERNEL_PACKAGE"
(cd "$WORK" && apt-get download "$KERNEL_PACKAGE" >/dev/null 2>&1)
DEB="$(ls "$WORK"/linux-image-*.deb | head -n 1)"
dpkg-deb --fsys-tarfile "$DEB" | tar -x -C "$WORK" --wildcards './boot/vmlinuz-*'
install -m 0644 "$(ls "$WORK"/boot/vmlinuz-* | head -n 1)" "$OUT/vmlinuz"
KERNEL_VERSION="$(dpkg-deb -f "$DEB" Version)"

echo "== system image from $BASE_IMAGE"
mkdir -p "$WORK/context"
install -m 0755 "$GUEST/job-init" "$WORK/context/job-init"
install -m 0644 "$GUEST/inbox.py" "$GUEST/export.py" "$WORK/context/"
cat > "$WORK/context/Dockerfile" <<DOCKERFILE
FROM $BASE_IMAGE
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update \\
 && apt-get install -y --no-install-recommends \\
      python3 python3-venv git jq zip unzip xz-utils bzip2 file bc less patch \\
      python3-pil python3-numpy python3-matplotlib python3-pandas \\
      procps iproute2 e2fsprogs util-linux ca-certificates \\
 && apt-get clean && rm -rf /var/lib/apt/lists/* /var/cache/apt/* /var/log/* \\
 && groupadd -g 1000 job && useradd -u 1000 -g 1000 -d /work -s /bin/bash job \\
 && mkdir -p /work /inbox /usr/local/lib/jobroom && chown 1000:1000 /work \\
 && ln -sf python3 /usr/bin/python
COPY job-init /job-init
COPY inbox.py export.py /usr/local/lib/jobroom/
DOCKERFILE
TAG="agenc-job-room-rootfs:build-$$"
docker build --quiet --network=host -t "$TAG" "$WORK/context" >/dev/null
CONTAINER="$(docker create "$TAG" /job-init)"
PACKAGES="$(docker run --rm "$TAG" dpkg-query -W -f='${Package} ${Version}\n' | wc -l)"
rm -f "$OUT/rootfs.squashfs"
docker export "$CONTAINER" | mksquashfs - "$OUT/rootfs.squashfs" -tar -comp zstd -Xcompression-level 15 -noappend -quiet -no-progress
docker rm "$CONTAINER" >/dev/null
docker rmi "$TAG" >/dev/null

sum() { sha256sum "$1" | cut -d' ' -f1; }
size() { stat -c %s "$1"; }
cat > "$OUT/manifest.json" <<JSON
{
  "version": $VERSION,
  "arch": "x86_64",
  "kernel": { "file": "vmlinuz", "bytes": $(size "$OUT/vmlinuz"), "sha256": "$(sum "$OUT/vmlinuz")", "package": "$KERNEL_PACKAGE", "packageVersion": "$KERNEL_VERSION" },
  "rootfs": { "file": "rootfs.squashfs", "bytes": $(size "$OUT/rootfs.squashfs"), "sha256": "$(sum "$OUT/rootfs.squashfs")", "base": "$BASE_IMAGE", "packages": $PACKAGES }
}
JSON
echo "== done"
cat "$OUT/manifest.json"
