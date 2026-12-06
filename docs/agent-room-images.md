# Agent room downloads

Pick an agent in Settings > Market. Download its room before connecting its login. The button shows the bytes still needed. If the base job room is missing, Desktop gets it first. Downloading an image leaves the paid jobs switch and the selected login as they were.

Cancel keeps the partial download. Resume checks the saved bytes and requests the rest. A wrong size or checksum discards the bad download. After switching to another room, use Remove in Settings. Grok Build, OpenCode, Hermes Agent and Antigravity CLI share one image. Removing it removes the files for all four. Desktop protects the room used by the active login, including another login for the same image.

## Files and sizes

The release repository is `tetsuo-ai/agenc-desktop-releases`. The tag is `agent-rooms-v1`, except for Codex's room, which 0.1.23 rebuilt with Codex 0.173.0 under `agent-rooms-v2` (`TAGS` in the script below): a published release's files are never replaced, because every Desktop that pins them downloads them by name. Desktop ships one release manifest per agent and CPU in `packaging/job-room-images/<agent>/<arch>.json`. It contains the display name, fixed asset URL, size, SHA-256 and the part to copy from the base. The kernel and the complete system image keep their original pins in `packaging/job-room-agent`, `job-room-codex` and `job-room-acp`.

| Asset group | Agents | x86_64 download with base | aarch64 download with base |
| --- | --- | ---: | ---: |
| claude-code | Claude Code | 153 MB | 151 MB |
| codex | Codex | 104 MB | 106 MB |
| acp | Grok Build, OpenCode, Hermes Agent, Antigravity CLI | 321 MB | 300 MB |

Settings rounds sizes to the nearest MiB and labels them MB. Each kernel matches the base kernel. Each SquashFS file has the same data as the base from byte 4096 through a long run of complete 1 MiB blocks. A delta contains the first 4096 bytes of the new image and everything after that shared run. No VM overlay or external patch program is needed.

Desktop checks the base root and a private copy of the kernel. It checks the delta, reconstructs the full root, then checks its size and SHA-256. Only then does it install the files and place the original manifest last. Each room keeps its own complete files. The VM checks its private copies again before boot. Removing a room leaves the base intact.

## Prepare a local release folder

Supply the verified builds in this layout. Each leaf contains the kernel, `rootfs.squashfs` and `manifest.json`. Input directories may be links to existing local builds.

```text
inputs/
  x86_64/{base,claude-code,codex,acp}/
  aarch64/{base,claude-code,codex,acp}/
```

Run this command from Desktop. Choose a new output folder.

```sh
python3 scripts/prepare-agent-room-release.py inputs ./agent-rooms-v1
```

To rebuild one group, give only that group's inputs and `--only <group> --write-pins`: the script writes that group's deltas and their release manifests in `packaging/job-room-images`, under the group's tag. Without `--write-pins` it checks them against those manifests.

The script verifies the input manifests, sizes and checksums. It writes and checks all six deltas and twelve release manifests before placing the output folder. It uses only local files.

```text
agent-rooms-v1/
  job-room-{claude-code,codex,acp}-{x86_64,aarch64}.delta
  {claude-code,codex,grok,opencode,hermes,antigravity}-{x86_64,aarch64}.json
```

The base files belong to the existing `job-room-v4` release. For local verification, `AGENC_AGENT_ROOM_FILES_URL` accepts an HTTP server bound to 127.0.0.1 or [::1]. It changes only where Desktop looks for the pinned asset. The server can handle HTTP Range for resume. If it returns the whole file, Desktop starts that file again.

To verify all twelve installs, run the local release test from Desktop.

```sh
AGENC_ROOM_IMAGE_INPUTS="$PWD/inputs" AGENC_ROOM_IMAGE_RELEASE="$PWD/agent-rooms-v1" \
  node_modules/.bin/vitest run tests/fixtures/room-images/layout.test.ts
```

On Linux with KVM and an X11 display, the built-app proof takes the local x86_64 base, prepared release folder, built practice wallet CLI and an evidence folder.

```sh
tests/fixtures/room-images/practice.sh inputs/x86_64/base agent-rooms-v1 ../protocol/packages/agenc-wallet/dist/cli.js ./evidence
```

The proof uses a fresh profile. Its image server interrupts the first delta transfer. Settings resumes it, and the proof checks the installed files against the shipping pins. The native Codex CLI then delivers a file to a practice buyer using a local model response. The final Settings step removes Codex after switching to Core.
