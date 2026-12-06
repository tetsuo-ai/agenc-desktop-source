#!/bin/bash
# Builds what a job's virtual computer boots from on a Mac with Apple silicon,
# where the room runs on Apple's Virtualization framework (through vfkit): the
# same read-only system image as build-job-room-image.sh, built for arm64, and
# Ubuntu's signed arm64 kernel, unpacked to the plain `Image` the framework
# boots.
#
#   scripts/build-job-room-image-arm64.sh <output-dir>
#
# The output directory then holds Image, rootfs.squashfs and manifest.json
# (their sizes and SHA-256). The job room refuses to start from files that do
# not match the manifest.
#
# Needs docker that runs linux/arm64 containers: natively on Apple silicon
# (colima, Docker Desktop), or through binfmt and qemu-user elsewhere. The
# other tools run in containers pinned by content, and no folder is shared
# with a container, so a docker inside a virtual machine works too. Nothing
# here runs as root on the host.
set -euo pipefail
umask 022

OUT="${1:?usage: build-job-room-image-arm64.sh <output-dir>}"
HERE="$(cd "$(dirname "$0")" && pwd)"
GUEST="$HERE/../src/main/market/jobRoom/guest"
VERSION="4"
PLATFORM="linux/arm64"
# Debian 12 "bookworm", slim, pinned by content: the same list of images as
# the x86-64 build, from which docker takes the arm64 one.
BASE_IMAGE="debian@sha256:7b140f374b289a7c2befc338f42ebe6441b7ea838a042bbd5acbfca6ec875818"
# Ubuntu 26.04, pinned by content: fetches the kernel with apt, which checks
# it against Ubuntu's signed package lists, and makes the system image.
TOOLS_IMAGE="ubuntu@sha256:d66b366dac61b575bee2aef07e9c26e8070096fbe84a3d4d3eb0da069b5d76db"
# The kernel is Ubuntu's own signed build, by default the version the x86-64
# room runs. Any recent generic one of Ubuntu 26.04 works: the build stops if
# something the room needs is a module instead of built in.
KERNEL_PACKAGE="${JOB_ROOM_KERNEL_PACKAGE:-linux-image-7.0.0-43-generic}"
KERNEL_RELEASE="${KERNEL_PACKAGE#linux-image-}"

mkdir -p "$OUT"
OUT="$(cd "$OUT" && pwd)"
# A build that stops half way must not leave a list that names other files.
rm -f "$OUT/manifest.json"
WORK="$(mktemp -d "$OUT/.build-XXXXXX")"
TAG="agenc-job-room-arm64-$$"
CONTAINER=""
cleanup() {
  if [ -n "$CONTAINER" ]; then docker rm "$CONTAINER" >/dev/null 2>&1 || true; fi
  docker rmi "$TAG-tools" "$TAG-rootfs" >/dev/null 2>&1 || true
  rm -rf "$WORK"
}
trap cleanup EXIT

echo "== tools and kernel: $KERNEL_PACKAGE"
mkdir -p "$WORK/tools"
cat > "$WORK/tools/kernel.sh" <<'KERNEL'
#!/bin/sh
# Inside the tools container: unpack the kernel package to the plain arm64
# Image, check that what the room needs is built in, and write the Image and
# a few facts about it to standard output as a tar.
set -eu
cd "$(mktemp -d)"
deb=$(ls /kernel/linux-image-*.deb)
dpkg-deb --fsys-tarfile "$deb" | tar -x --wildcards './boot/vmlinuz-*'
cp boot/vmlinuz-* kernel
hex() { od -An -tx1 -j "$2" -N "$3" "$1" | tr -d ' \n'; }
u16() { od -An -tu2 -j "$2" -N 2 "$1" | tr -d ' '; }
u32() { od -An -tu4 -j "$2" -N 4 "$1" | tr -d ' '; }
cut_out() { tail -c "+$(($2 + 1))" "$1" | head -c "$3"; }
# Ubuntu wraps the kernel by release: gzip (24.04), or an EFI program whose
# .linux section is an EFI zboot image that holds the kernel packed with zstd
# (26.04). Each pass takes one wrapper off.
unpacked=""
for pass in 1 2 3 4; do
  # "ARMd" at 0x38 marks the plain Image.
  [ "$(hex kernel 56 4)" = 41524d64 ] && break
  if [ "$(hex kernel 0 2)" = 1f8b ]; then
    gzip -dc kernel > next
    unpacked="$unpacked gzip"
  elif [ "$(hex kernel 0 2)" = 4d5a ] && [ "$(hex kernel 4 4)" = 7a696d67 ]; then
    # "MZ" then "zimg": the payload's offset, length and packing follow.
    kind=$(dd if=kernel bs=1 skip=24 count=8 2>/dev/null | tr -d '\000')
    cut_out kernel "$(u32 kernel 8)" "$(u32 kernel 12)" > payload
    case "$kind" in
      gzip) gzip -dc payload > next ;;
      zstd | zstd22) zstd -q -dc payload > next ;;
      *) echo "kernel: a zboot image packed with '$kind'" >&2; exit 1 ;;
    esac
    unpacked="$unpacked zboot-$kind"
  elif [ "$(hex kernel 0 2)" = 4d5a ]; then
    # Another EFI program: the kernel is its ".linux" section.
    pe=$(u32 kernel 60)
    count=$(u16 kernel $((pe + 6)))
    table=$((pe + 24 + $(u16 kernel $((pe + 20)))))
    i=0
    while [ "$i" -lt "$count" ]; do
      at=$((table + 40 * i))
      if [ "$(hex kernel "$at" 8)" = 2e6c696e75780000 ]; then
        cut_out kernel "$(u32 kernel $((at + 20)))" "$(u32 kernel $((at + 16)))" > next
        break
      fi
      i=$((i + 1))
    done
    [ -s next ] || { echo "kernel: an EFI program without a .linux section" >&2; exit 1; }
    unpacked="$unpacked efi-section"
  else
    echo "kernel: $(hex kernel 0 8) is no kernel format this knows" >&2
    exit 1
  fi
  mv next kernel
done
[ "$(hex kernel 56 4)" = 41524d64 ] || { echo "kernel: no plain arm64 Image inside" >&2; exit 1; }

# The room boots without an initrd, so everything it needs must be built in.
dpkg-deb --fsys-tarfile /kernel/linux-buildinfo-*.deb | tar -x -O --wildcards './usr/lib/linux/*/config' > config
missing=""
for option in VIRTIO VIRTIO_PCI PCI_HOST_GENERIC VIRTIO_MMIO VIRTIO_BLK VIRTIO_CONSOLE \
  SQUASHFS SQUASHFS_ZSTD EXT4_FS DEVTMPFS DEVTMPFS_MOUNT TMPFS BLK_DEV_INITRD \
  MAGIC_SYSRQ ARM_PSCI_FW; do
  grep -qx "CONFIG_$option=y" config || missing="$missing $option"
done
[ -z "$missing" ] || { echo "kernel: not built in:$missing" >&2; exit 1; }

mv kernel Image
{
  echo "packageVersion=$(dpkg-deb -f "$deb" Version)"
  echo "packageSha256=$(sha256sum "$deb" | cut -d' ' -f1)"
  echo "unpacked=${unpacked# }"
} > kernel.txt
tar -c Image kernel.txt
KERNEL
cat > "$WORK/tools/Dockerfile" <<DOCKERFILE
FROM $TOOLS_IMAGE
ENV DEBIAN_FRONTEND=noninteractive
RUN sed -i 's/^Components: .*/Components: main/' /etc/apt/sources.list.d/ubuntu.sources \\
 && apt-get update \\
 && apt-get install -y --no-install-recommends squashfs-tools zstd \\
 && mkdir /kernel && chown _apt /kernel && cd /kernel \\
 && apt-get download $KERNEL_PACKAGE linux-buildinfo-$KERNEL_RELEASE \\
 && rm -rf /var/lib/apt/lists/*
COPY kernel.sh /usr/local/bin/kernel.sh
DOCKERFILE
chmod 0755 "$WORK/tools/kernel.sh"
docker build --quiet --platform "$PLATFORM" --network=host -t "$TAG-tools" "$WORK/tools" >/dev/null
docker run --rm --platform "$PLATFORM" --network=none "$TAG-tools" kernel.sh | tar -x -C "$WORK" Image kernel.txt
install -m 0644 "$WORK/Image" "$OUT/Image"
fact() { sed -n "s/^$1=//p" "$WORK/kernel.txt"; }

echo "== system image from $BASE_IMAGE ($PLATFORM)"
mkdir -p "$WORK/context"
install -m 0755 "$GUEST/job-init" "$WORK/context/job-init"
install -m 0644 "$GUEST/inbox.py" "$GUEST/export.py" "$WORK/context/"
# The same system as build-job-room-image.sh; a test keeps the two equal.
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
docker build --quiet --platform "$PLATFORM" --network=host -t "$TAG-rootfs" "$WORK/context" >/dev/null
CONTAINER="$(docker create --platform "$PLATFORM" "$TAG-rootfs" /job-init)"
PACKAGES="$(docker run --rm --platform "$PLATFORM" --network=none "$TAG-rootfs" dpkg-query -W -f='${Package} ${Version}\n' | wc -l | tr -d ' ')"
rm -f "$OUT/rootfs.squashfs"
docker export "$CONTAINER" \
  | docker run --rm -i --platform "$PLATFORM" --network=none "$TAG-tools" sh -c \
      'mksquashfs - /tmp/rootfs.squashfs -tar -comp zstd -Xcompression-level 15 -noappend -quiet -no-progress >&2 && cat /tmp/rootfs.squashfs' \
  > "$OUT/rootfs.squashfs"

sum() { if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d' ' -f1; }
size() { wc -c < "$1" | tr -d ' '; }
cat > "$OUT/manifest.json" <<JSON
{
  "version": $VERSION,
  "arch": "aarch64",
  "kernel": { "file": "Image", "bytes": $(size "$OUT/Image"), "sha256": "$(sum "$OUT/Image")", "package": "$KERNEL_PACKAGE", "packageVersion": "$(fact packageVersion)", "packageSha256": "$(fact packageSha256)", "unpacked": "$(fact unpacked)" },
  "rootfs": { "file": "rootfs.squashfs", "bytes": $(size "$OUT/rootfs.squashfs"), "sha256": "$(sum "$OUT/rootfs.squashfs")", "base": "$BASE_IMAGE", "platform": "$PLATFORM", "packages": $PACKAGES }
}
JSON
echo "== done"
cat "$OUT/manifest.json"
