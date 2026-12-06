# AgenC on Snap Store

The Snap package is named `agenc`, displays **AgenC**, targets Linux amd64 and
uses the Ubuntu 24.04 `core24` base. Store publication requires a publisher
account, registration of the name and Canonical's classic-confinement review.
A local build or installation does not establish any of those approvals.

## Build

Use the same pinned Core artifacts, clean Core source overlay/attestation and
Whisper artifacts as the other Linux installers. `snap:prepare` runs the normal
Electron assembly and its verification hooks, including the release-source check.
The staged payload can be published, so it must come from clean `origin/main`.
For a throwaway local test only, set `AGENC_ALLOW_NON_MAIN_BUILD=1` explicitly.
It does not publish anything.

```sh
npm ci
npm run private-core:fetch:linux
npm run whisper-engine:ensure
npm run typecheck
npm run test:packaging
npm run snap:prepare
```

For a Core source overlay, set `AGENC_CORE_RUNTIME_SOURCE_DIR` and
`AGENC_CORE_RUNTIME_ATTESTATION` as documented in the Core packaging workflow.
Move a previous `dist/snap/project` aside before preparing another build.

Build the resulting project in a core24 environment. For example, with the
Canonical Snapcraft image used for the initial package (with `core24` installed
on the host for the dependency linter):

```sh
docker run --rm \
  --mount type=bind,src="$PWD/dist/snap/project",dst=/project \
  --mount type=bind,src=/snap/core24,dst=/snap/core24,readonly \
  --workdir /project \
  ghcr.io/canonical/snapcraft@sha256:0443273552768a3230c2ede3aa47e567da0242bfbb0a7bb1283093208c404a0c \
  pack --destructive-mode
```

Here `--destructive-mode` builds inside the disposable container. Do not use
that option to build directly on the developer's host. A standard Snapcraft
LXD build in `dist/snap/project` is another option.

The recipe stages desktop libraries and relocates dynamic amd64 ELF files to
the base loader. Application libraries use paths relative to their own revision
so a store refresh cannot redirect a running old revision to new app libraries.
Host `HOME`, `PATH` and `LD_LIBRARY_PATH` are not replaced by the launcher.
Payload staging preserves relative npm command links and rejects absolute,
external or broken links. A copied command must still resolve after the build
directory is removed and the package is installed at another path.
The Electron PTY addon is rebuilt against the actual Electron version in
core24; a binary compiled on a newer host can require an incompatible glibc.
The recipe pins PatchELF 0.19.1 and its archive checksum because older versions
can corrupt the initialization address in libraries built with lld, including
libvips ([upstream issue](https://github.com/NixOS/patchelf/issues/639)).

The relocation step checks Core, bundled Node and Whisper input digests before
modification, updates the relevant packaged identities and records before/after
native digests in `resources/snap-relocation.json`. This is an explicit packaging
transformation of verified inputs. It does not claim that the transformed native
bytes still match the original runtime archive. Runtime manifest verification
remains enabled; the store assertion seals the final snap.

The launcher requests Chromium's user-namespace sandbox, without a setuid helper
or `--no-sandbox`. Native startup must be tested under snapd on the target system
before release. Store delivery does not certify that application code is free
of defects.

## Local verification

Run Canonical's review tools against the final artifact before uploading:

```sh
review-tools.snap-review dist/snap/project/agenc_0.1.0_amd64.snap --json
```

An unapproved classic snap reports `confinement_classic`. Resolve every other
error before requesting review. `--allow-classic` can isolate packaging checks
locally; it does not grant Store approval.

Run `python3 packaging/snap/test_packaging.py` with `patchelf` 0.19.1 or newer installed. Then
install the generated artifact for local testing:

```sh
sudo snap install --dangerous --classic dist/snap/project/agenc_0.1.0_amd64.snap
snap run agenc
```

`--dangerous` is only for a local artifact without a store assertion. A published
installation uses `snap install agenc --classic` instead. Check fresh onboarding,
Core readiness, bundled Whisper, native PTY/tools, project access, encrypted
credential storage and a second launch. Preserve existing `.deb` user data.

## Publisher and listing

1. Sign in to the intended Ubuntu One account with `snapcraft login`.
2. Confirm the publisher with `snapcraft whoami`, then `snapcraft register agenc`.
   A missing public listing alone does not establish name availability.
3. Set the publisher display name and listing in the Snapcraft dashboard. Select
   the Development category (`development`), use the AgenC logo from
   `build/icons/icon_512.png`, and add real app screenshots. Keep automatic
   metadata updates on release disabled when editing the store copy separately,
   so an older uploaded revision cannot replace the current listing text.
4. Upload the tested artifact to `edge`, complete the classic review, and test
   the store-delivered revision before promoting that same revision to stable.

```sh
snapcraft upload --release=edge dist/snap/project/agenc_0.1.0_amd64.snap
snapcraft status agenc
# After review and store-installed verification:
snapcraft release agenc <verified-revision> stable
```

Suggested classic-confinement review explanation:

> AgenC is a desktop workspace for software development with an AI coding agent.
> Users select existing project directories and ask it to edit source files, run
> their development commands, use Git, launch their installed compilers and SDKs,
> and connect local MCP/plugin tools. Those commands and their dependencies are
> chosen by the user and are not a fixed set packaged inside this snap. Strict
> confinement with the home interface cannot provide general access to those
> host toolchains, user-selected locations and development configuration. We
> request classic confinement as a development tool. AgenC retains its own
> session permissions and Chromium renderer sandbox; classic confinement is
> not presented as a security certification.

This text is a prepared submission, not evidence of Canonical approval. Follow
[the classic-confinement process](https://snapcraft.io/docs/how-to-classic/)
and [snap registration](https://snapcraft.io/docs/registering-your-app-name/).
