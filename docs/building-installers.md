# Building the Desktop installers

How the macOS, Windows and Linux installers are built from a clean checkout.
Official builds are published by the AgenC team. This document covers how an
installer is built from source. Publishing and deployment are done by the team
and are not described here. The build paths below also support future
Developer ID releases where noted.

A certificate is optional only for ad-hoc builds that require a first-launch
workaround. A public browser download that passes Gatekeeper requires a paid
Apple Developer Program membership, Developer ID Application signing and
notarization. See [Signatures](#signatures).

The ordered release procedure, its preflight and its checklist are the team's
internal runbook and are not in this repository. This document is the
reference for what each step does and why.

## Build only from origin/main

Every installer that reaches a user is built from `origin/main`, never from a
local branch, a remote feature branch, or a checkout with uncommitted work.

```bash
git fetch origin main
git switch --detach origin/main
git status --porcelain   # must print nothing
```

This is not advice. `scripts/assert-release-source.mjs` runs first in every
`dist` target and exits non-zero unless the checkout is exactly `origin/main`
with a clean tree. It prints the commit so the build log carries provenance.

Run builder commands from the repository root. Relative lifecycle hook paths are
resolved against the caller's working directory, including with `--projectDir`.
The shared `beforePack` and `artifactBuildStarted` hooks guard normal packing
and installer targets using this configuration. After packing, Desktop compares
the main and renderer switch records inside `app.asar`. It also checks the
installed Market catalog against the SHA-256 digest in the archive.
It stages the matching job room and approves that builder invocation.
Overlapping builds have separate approvals. A release refuses `--prepackaged`.
A throwaway installer with `AGENC_ALLOW_NON_MAIN_BUILD=1` also checks the
supplied app, catalog, room record and room program checksum before reporting
the artifact. It discards the installer if that check fails. A prepackaged
`--dir` run does no packing or artifact creation and fires neither hook.
Custom configurations that remove these hooks are outside this enforcement.

It exists because the rule was broken once. A release build was started from a
long-lived branch that was 270 commits behind main and nothing objected. That
matters more than it sounds: a shipped bundle records no commit of its own, so
after the fact there is no way to tell which source produced it. The installers
pin exact artifacts by SHA-256, so the wrong build ships silently and verifies
perfectly against itself.

Local throwaway builds, including a test copy for the owner, must explicitly
set `AGENC_ALLOW_NON_MAIN_BUILD=1` on the build command. Never set it for a
release or publish an artifact produced with it.

The ignored `/_private-core-source/` checkout and `node_modules` (including a
symlink) do not make the Desktop tree dirty. Core still has its own source
and attestation checks.

## What goes into a build

An installer is four things assembled by electron-builder:

1. The Desktop app, built from this repository by `electron-vite build`.
2. The private Core runtime, an architecture-specific archive published by
   `tetsuo-ai/agenc-releases` and pinned in `packaging/private-core-release.json`.
3. A Core source overlay. The published runtime lags the Core commit the
   Desktop is written against, so `packaging/private-core-source.json` pins a
   Core commit whose built `runtime/` (`bin`, `dist`, `plugins`, package
   metadata) is laid over the release archive. The native Node binary and the
   addons always come from the signed release archive, never from the overlay.
4. The bundled Whisper engine, built from pinned whisper.cpp sources.

`scripts/electron-builder-after-pack.cjs` stages 2, 3 and 4 into the packaged
app. It fails closed: a runtime whose digest, platform or architecture does not
match the pin, or an overlay whose build attestation does not match the source
commit, stops the build.

What that proves, and what it does not: the digests bind the bytes to the pins
checked into this repository, and the attestation binds the overlay to the
source commit it was built from on this machine. Neither is a signature over an
upstream build, so a compromised build host can produce a self-consistent
result. The `SHA256SUMS` published beside a release is likewise a check against
corruption in transit, not against a publisher who replaces both.


## Hosts

| Target | Build host | Why |
| --- | --- | --- |
| `darwin-arm64` dmg | Apple silicon macOS | Whisper engine refuses a non-native target |
| `darwin-x64` dmg | Apple silicon macOS with an x86_64 Node under Rosetta | see [Intel on Apple silicon](#intel-on-apple-silicon) |
| `linux-x64` AppImage + deb | x86_64 Linux | native |
| `win32-x64` nsis | x86_64 Linux with wine | the Whisper engine cross-compiles with mingw-w64; there is no supported native Windows build host |

## Once per host

Install the host's build tools first. The Whisper engine is compiled from
source on every host that bundles it, and the Core install builds native npm
addons, so a machine with only Node cannot finish either.

- macOS: Xcode command line tools (`xcode-select --install`), a selected
  developer directory (`xcode-select -p`), and CMake. Rosetta is needed for the
  Intel build (`softwareupdate --install-rosetta`).
- Linux: `build-essential`, `cmake`, and for the Windows target
  `mingw-w64` and `wine`.

Then install the Desktop dependencies from the lockfile, in the Desktop
checkout, once:

```bash
cd <desktop checkout>
npm ci --strict-allow-scripts
```

Node has to satisfy Core's `devEngines`, which pins both the Node range and
the exact npm version. A newer bundled npm fails the Core install with
`EBADDEVENGINES` before anything is compiled. Read the requirement:

```bash
git -C <core checkout> show <pinned commit>:package.json | node -p \
  "JSON.parse(require('node:fs').readFileSync(0,'utf8')).devEngines"
```

Read it from the pinned commit, not from whatever a Core checkout is on: the
requirement moves.

If the host npm differs, install the exact one beside the build and put it
first on `PATH` for the whole build, not just for the first command. The Core
build re-invokes `npm` for its workspaces, so `npx npm@<version> run build`
passes the check and then fails inside the workspace.

```bash
mkdir -p /tmp/npm-pinned && (cd /tmp/npm-pinned && npm i npm@11.17.0)
mkdir -p /tmp/npm-pinned/bin
ln -sf /tmp/npm-pinned/node_modules/npm/bin/npm-cli.js /tmp/npm-pinned/bin/npm
export PATH=/tmp/npm-pinned/bin:$PATH
```

Set a umask that does not create group-writable directories. Whisper staging
refuses a destination with group or other write bits, and a `umask 002` host
(the Ubuntu default for a user-private group) fails late, after the Core
runtime is already staged:

```
Error: Whisper directory must be owned, non-symlink and not shared writable
```

```bash
umask 022
```

## Build the Core overlay

Once per release, on each host. The attestation binds the ignored build output
to the pinned commit, so it has to be generated immediately after the build and
before packaging.

```bash
cd <desktop checkout>
PIN=$(node -p "require('./packaging/private-core-source.json').sourceCommit")
git -C <core checkout> worktree add /tmp/rel-core-src "$PIN"

cd /tmp/rel-core-src && npm ci && npm run build

cd <desktop checkout>
export AGENC_CORE_RUNTIME_SOURCE_DIR=/tmp/rel-core-src/runtime
npm run private-core:attest
```

`private-core:attest` writes `build/private-core-source-attestation.json`.
`AGENC_CORE_RUNTIME_SOURCE_DIR` must stay set for every packaging command that
follows; staging recomputes the inventory and rejects any later change.

## macOS

```bash
cd <desktop checkout>
npm run private-core:fetch:mac            # both architectures
npm run whisper-engine:ensure             # Apple silicon engine
npx electron-vite build
```

For the Intel build, prepare its engine first; see
[Intel on Apple silicon](#intel-on-apple-silicon).

After preparing the runtime overlay, Electron output and target's Whisper engine,
use the same packaging command in both modes:

```bash
npm run dist:mac:installer -- --arch arm64  # or x64
```

With no signing configuration it stages the app, ad-hoc signs it with the
hardened runtime, verifies its seal and creates `dist/AgenC-<version>-<arch>.dmg`.
It prints a Gatekeeper warning. With `AGENC_MAC_SIGNING_IDENTITY` and
`APPLE_KEYCHAIN_PROFILE` it signs with Developer ID, submits an app ZIP to
`notarytool`, requires `Accepted`, staples and validates the app, builds and signs
the DMG, submits and staples that too, and requires Gatekeeper assessments to pass.
Incomplete credentials or any rejection fail the build, with no fallback to ad-hoc.
The command does not publish, enable updates, or change Windows/Linux packaging.

Verify the generated installer, selecting the matching Node architecture:

```bash
NODE=node                                # see below for the Intel build
$NODE scripts/verify-macos-installer.mjs --allow-adhoc --dmg dist/AgenC-<version>-arm64.dmg
# For Developer ID builds, omit --allow-adhoc.
```

Both verifiers refuse an app whose architecture is not the running Node's, and
the installer verifier launches the other one with its own executable, so the
Intel build needs `NODE="arch -x86_64 /tmp/node-v26.8.1-darwin-x64/bin/node"`.
Packaging itself can stay on the normal arm64 Node.

`verify-macos-installer.mjs` mounts the DMG, copies the app into an isolated
Applications directory, and launches it with a brand-new `HOME`, no global
`agenc` on `PATH`, and only the packaged Node, then waits for the runtime to
report ready. It is a packaging and runtime check: with `--allow-adhoc` it
drops the Developer ID and notarization requirements and spawns the executable
directly, so it does not exercise Gatekeeper and is not evidence about what a
reader who downloads the file through a browser will see. Test that separately,
on a clean Mac, from a browser-downloaded file.

### Intel on Apple silicon

`scripts/build-whisper-engine.mjs` refuses a target that is not the running
platform and architecture, and the check reads `process.arch`. An x86_64 Node
run under Rosetta reports `x64`, which satisfies it, and the CMake arguments
already carry `-DCMAKE_OSX_ARCHITECTURES=x86_64`, so the engine is a real Intel
binary rather than a translated one:

```bash
curl -sSL -o /tmp/node-x64.tar.gz https://nodejs.org/dist/v26.8.1/node-v26.8.1-darwin-x64.tar.gz
tar xzf /tmp/node-x64.tar.gz -C /tmp
arch -x86_64 /tmp/node-v26.8.1-darwin-x64/bin/node \
  scripts/build-whisper-engine.mjs --platform darwin --arch x64
```

Do this before packaging the Intel build, not after: staging the engine is part
of packaging. Packaging then runs under the normal arm64 Node, which downloads
the Intel Electron itself, but both verifiers have to run under that same
x86_64 Node.

## Linux

```bash
npm run private-core:fetch:linux
npm run whisper-engine:ensure
npx electron-vite build
node scripts/build-update-artifacts.mjs --platform linux
```

Output lands in `dist/updates/linux-x64/`: an AppImage and a `.deb`, and, for
each package whose feed is configured in `packaging/desktop-update-source.json`,
its channel file: `latest-linux.yml` lists only the AppImage (which carries its
own blockmap) and `latest-deb-linux.yml` only the `.deb`. Nothing is signed at
build time; the channel files are signed afterwards on the release Mac
([update-releases.md](update-releases.md)).

The Linux artifacts require the glibc of the host that built them. node-pty
ships no `linux-x64` prebuild, so its install script compiles `pty.node` on the
host, and Core's native helpers (`agenc-process-broker`, `agenc-landlock-run`)
and the Whisper engine are compiled there too. The Debian package declares no
`libc6` floor: `electron-builder.yml` lists only gtk, nss, libstdc++ and libgcc.
On an older system the install succeeds and the parts that need the newer glibc
fail to load. The 0.1.3 builds came from a glibc 2.42 host (Ubuntu 26.04) and
need `GLIBC_2.42` (`cfsetispeed@GLIBC_2.42`, measured on the shipped package),
which shuts out Ubuntu 24.04 LTS (2.39) and Debian 13 (2.41). The 0.1.4 builds
came from Ubuntu 24.04 and need `GLIBC_2.38`, set by the Core helpers and
`whisper-cli`. The AppImage packs the same files. Measure it on every release,
over every native file rather than `pty.node` alone, and state it in the
release notes and on the website:

```bash
rm -rf /tmp/agenc-deb && mkdir /tmp/agenc-deb
dpkg-deb -x dist/updates/linux-x64/AgenC-<version>-linux-amd64.deb /tmp/agenc-deb
find /tmp/agenc-deb -type f -not -path '*/node_gyp_bins/*' -print0 \
  | xargs -0 file -N -F $'\t' | awk -F '\t' '$2 ~ /^ ELF/ {print $1}' \
  | while IFS= read -r f; do
      v=$(objdump -T "$f" 2>/dev/null | grep -o 'GLIBC_[0-9.]*' | sort -Vu | tail -1)
      [ -n "$v" ] && echo "$v ${f#/tmp/agenc-deb}"
    done | sort -V | tail -6
```

Every ELF file counts, whatever its name or mode. `node_gyp_bins` holds a copy
of the build host's `python3` that node-gyp leaves behind; the app never runs
it, so it does not count.

## Windows, from Linux

`npm run dist:win` builds the Windows installer on the Linux host: the release
source check, the Core fetch, the Whisper engine, the app build, and
`scripts/build-update-artifacts.mjs --platform win32`, which accepts a Windows
target on Linux because NSIS runs there under wine and there is no native
Windows build host. It writes to `dist/updates/win32-x64/` with the same
artifact name as the other targets, and with the update feeds configured also
`latest.yml` and the installer's blockmap. The shared `beforePack` hook
enforces the release-source check again when packaging.

```bash
npm run dist:win
```

`whisper-engine:ensure:win` (part of `dist:win`) reuses an existing
`build/whisper-engine-artifacts/win32-x64` when `verifyWhisperArtifact` accepts
it, so a host without the cross compiler can package a previously built
engine; a host with neither cannot build Windows.

The cross toolchain needs `mingw-w64` and `cmake` from the distribution, and
wine for the NSIS step. The Core runtime published with 0.17.0 for Windows
predates the Whisper and skills RPCs, which is exactly what the source overlay
replaces, so a Windows installer built this way has the same feature set as the
other two.

Windows sessions run in bypass mode: Core has no Windows sandbox yet and
refuses the sandboxed modes, so the composer offers only bypass there. Core
also needs Git for Windows for `bash.exe`, or `AGENC_SHELL` pointing at it.

## Checking what a build actually contains

Read the staged manifest rather than trusting the log. This says what was
assembled, not that it runs: a cross-compiled engine and a clean package are
not evidence of feature parity, and the Linux and Windows builds have to be
installed and launched on their own operating systems before a release.

```bash
python3 - <<'PY'
import json
m = json.load(open('<unpacked>/resources/agenc-core/runtime-manifest.json'))
print(m['runtimeVersion'], m['platform'], m['arch'], m.get('sourceCommit'))
PY
ls <unpacked>/resources/agenc-whisper/bin
```

`sourceCommit` must equal the pin in `packaging/private-core-source.json`. If it
is absent, the overlay did not run and the app carries the older published
runtime.

## Signatures

Ad-hoc signing is not adequate for a normal public macOS download. The
manual installer command supports both ad-hoc and Developer ID builds explicitly.

- macOS builds are sealed ad-hoc (`codesign --sign -`) with the hardened
  runtime and the app's own entitlements. That is a real signature, which is
  what Apple silicon requires in order to run a binary at all; it simply names
  no developer. A reader who downloads the DMG through a browser gets a
  quarantined app that Gatekeeper blocks on first launch. On macOS 15 and later
  the old right-click-and-Open shortcut no longer clears it: the reader opens
  System Settings, goes to Privacy and Security, and chooses Open Anyway for
  the blocked app. That is a real cost, and the only thing that removes it is
  Developer ID signing with notarization.
- Windows installers carry no Authenticode signature, so SmartScreen shows
  the unknown-publisher prompt on first install.
- Linux AppImages and `.deb` packages are not signed at all, as usual.

`npm run dist:mac` selects the Developer ID path and starts with
`release:preflight:mac`. The current invitation DMGs use
`npm run dist:mac:installer -- --arch arm64` and `--arch x64` instead.
Ad-hoc seals establish file integrity, not a named publisher or notarization.
0.1.7 also has a custom macOS bundle updater; it does not require Squirrel
for the ad-hoc bundle replacement path. See [update-releases.md](update-releases.md).

## Where the files go

0.1.7 downloads go through
`https://agenc.ag/api/desktop/invite/<platform>?code=AGNC-XXXXX-XXXXX-XXXXX-XXXXX&version=0.1.7`.
The accepted platform names are `mac-arm64`, `mac-x64`, `windows`,
`linux-deb` and `linux-appimage`. The website's
`apps/web/lib/desktop-release.ts` maps them to exact private release names.
`DESKTOP_PUBLIC` stays false and `DESKTOP_INVITATION_ONLY` stays true.
The old `/download/<platform>` route is closed for this release.

The route checks a SHA-256 hash of the code against the allowlist. It checks
claim eligibility, finds the matching release asset through GitHub's API,
and requires an HTTPS redirect to `release-assets.githubusercontent.com`.
It atomically records the platform before returning that redirect. Only
code hashes are stored in the public website repository. Plaintext owner
codes stay in this private Desktop repository. The database records code
hash, platform, first/last use, count and a hash of the first request's IP.

The first successful claim fixes the platform and starts a 30-minute retry
window. Same-platform retries do not extend it. Another platform is refused.
A GitHub API failure before the claim does not consume the code. A failed
asset transfer after the redirect does consume the window. IP changes do
not reset it. Responses are no-store and private. See
[Invitation operations](../release/invitations/README.md) for generation,
release-check hashes, database queries and route failures.

## Owner setup for notarized downloads

A browser-downloaded Mac app cannot pass Gatekeeper normally without Developer
ID signing and notarization; the terminal installer is a workaround, not that fix.
Apple may still show its ordinary “downloaded from the Internet” confirmation for
notarized apps. Do not promise literally no dialog.

1. Enroll the publisher in the [Apple Developer Program](https://developer.apple.com/programs/enroll/)
   (US$99/year, or local pricing). This is the regular program, not Enterprise.
2. The Account Holder creates a [Developer ID Application certificate](https://developer.apple.com/help/account/certificates/create-developer-id-certificates)
   using a CSR from the signing Mac. Keep its private key. Export certificate plus
   private key as a password-protected `.p12` for CI. A Developer ID Installer
   certificate is not needed for a DMG.
3. Store the `.p12` (or its base64 representation) and export password in the CI
   secret store as `MAC_CERTIFICATE_P12` and `MAC_CERTIFICATE_PASSWORD`. Import it
   into an isolated, unlocked build keychain, grant codesign noninteractive access,
   add that keychain to the build user's search list, and delete it after the job.
   Do not commit either file or print secret values. Set `AGENC_MAC_SIGNING_IDENTITY`
   to the imported Developer ID Application certificate's SHA-1 identity hash.
4. Create an Apple Account app-specific password for notarization. Store `APPLE_ID`,
   `APPLE_TEAM_ID` and `APPLE_APP_SPECIFIC_PASSWORD` as CI secrets. During job setup,
   put them into the isolated keychain using `xcrun notarytool store-credentials`
   with `--apple-id`, `--team-id`, `--password` and `--keychain`. Set
   `APPLE_KEYCHAIN_PROFILE` to that profile name and `APPLE_KEYCHAIN` to that
   keychain path. The packaging command passes the profile to `notarytool`; it
   does not accept or embed secrets on its own command line. Local builders can
   create the profile once with the same tool. No real identity or profile is
   supplied by this repository.
5. Run the preparation steps above, then `npm run dist:mac:installer -- --arch arm64`
   (and the x64 variant). Do not set `CSC_IDENTITY_AUTO_DISCOVERY=false`. The
   imported signing key must be available to codesign and electron-builder.
6. Run the installer verifier without `--allow-adhoc`, test a browser download on
   a clean Mac, then publish new versioned assets and new `SHA256SUMS`. Update the
   website and terminal installer pins together. Never overwrite a pinned release.

The command uses electron-builder's nested-code signing for Electron, bundled
Node, native addons and Whisper before notarization. A signing, submission,
stapling or Gatekeeper failure stops packaging. Signed update builds through
`dist:mac` retain their stricter preflight; configuring a download certificate
alone does not publish an update or change invitation access.

## Current invitation installation paths

Each command below fetches a script over HTTPS. The placeholder must be
replaced with the recipient's code. Give each person one code.

macOS, as the normal user:

```sh
curl -fsSL https://get.agenc.ag/desktop.sh | sh -s -- AGNC-XXXXX-XXXXX-XXXXX-XXXXX
```

Windows, normal 64-bit PowerShell 5.1+, never administrator PowerShell:

```powershell
& ([scriptblock]::Create((irm https://get.agenc.ag/desktop.ps1))) AGNC-XXXXX-XXXXX-XXXXX-XXXXX
```

The environment form sets the code before evaluation:

```powershell
$env:AGENC_INVITE_CODE = "AGNC-XXXXX-XXXXX-XXXXX-XXXXX"
irm https://get.agenc.ag/desktop.ps1 | iex
```

Ubuntu 24.04+ or Debian 13, with wget first for stock desktops without curl:

```sh
wget -qO- https://get.agenc.ag/desktop-linux.sh | sh -s -- AGNC-XXXXX-XXXXX-XXXXX-XXXXX
curl -fsSL https://get.agenc.ag/desktop-linux.sh | sh -s -- AGNC-XXXXX-XXXXX-XXXXX-XXXXX
```

`curl -fsSL` fails on HTTP errors, hides progress, shows errors and follows
redirects. `wget -qO-` writes the script quietly to stdout. `|` sends it to
stdin of the shell. `sh -s -- CODE` reads commands from stdin and passes
CODE as the first argument. An exported `AGENC_INVITE_CODE` is the fallback;
an explicit argument wins. In PowerShell, `irm` fetches text,
`scriptblock::Create` parses it, and `&` invokes it with the code. In the
environment form, `iex` evaluates the piped text.

Linux wraps its install body in a function called on the last line.
PowerShell wraps its body in a script block. An incomplete body does not
run. The macOS script currently runs at top level and lacks that cut-off
download protection. Save and review it after a successful fetch if you
need to avoid streaming execution. This is a code limitation, not a checksum
guarantee: checksums cover the downloaded installer, not the script itself.

Each script validates format, checks the system, requests the invitation
route with a pinned version, follows its redirect into a temporary folder,
and compares the file with a pinned SHA-256 before installing. The curl and
PowerShell asset downloads enforce HTTPS redirects. The wget fallback does
not restrict redirect protocols. It still verifies SHA-256 before apt runs.
Temporary downloads are cleaned after normal completion or handled failures.

| Platform | Installation and refusals |
| --- | --- |
| macOS | Requires 13.5+. Chooses native Apple silicon even under Rosetta, or Intel. Mounts the verified DMG read-only, checks the app seal before and after copying into a sibling staging folder, then moves it without overwriting. Defaults to `~/Applications/AgenC.app`. Refuses sudo, an existing destination, and `/Applications/AgenC.app` with the default destination. `--destination /absolute/folder` after the code selects a writable target and skips the separate `/Applications` check. It refuses quarantine and never strips it or opens the app. |
| Windows | Requires Windows 10/11 x64 desktop and 64-bit PowerShell 5.1+. Refuses elevation, running AgenC, registered installs in either registry view, and occupied per-user or Program Files paths. An empty ordinary leftover folder is allowed when no install is registered. Verifies SHA-256 and refuses Mark-of-the-Web. Runs NSIS silently with `/S /currentuser /D=...` into `%LOCALAPPDATA%\Programs\AgenC`. Never removes security attributes or launches the app. NSIS failure may leave partial installed state. Sessions also need Git for Windows. |
| Linux deb | Requires x86_64, amd64 packages, apt and glibc 2.38+. Downloads under `/tmp` with curl or wget. Verifies SHA-256 before `sudo apt-get install -y --no-remove -o DPkg::Lock::Timeout=120` with stdin detached. sudo prompts on the terminal; root skips sudo. Installs under `/opt/AgenC`. The package makes `chrome-sandbox` root-owned mode 4755. Upgrades older packages; leaves 0.1.7 or newer alone without a claim. Adds no repository and does not launch the app. |
| Linux AppImage | Separate invitation platform. Direct download only, with a manual checksum check and `chmod +x`. Requires glibc 2.38+, FUSE 2 and permitted sandbox support. Default Ubuntu 24.04+ sandbox restrictions block it; use deb there. |

For Gatekeeper after a browser download, open the app once, choose Done,
then System Settings > Privacy & Security > Open Anyway. Authenticate and
confirm Open. Windows browser downloads may require Keep, then SmartScreen's
More info > Run anyway. Smart App Control or managed-device policy can
block the unsigned app without an override. These scripts do not disable
security policy, remove quarantine or remove Mark-of-the-Web.

The public [install guide](https://agenc.ag/docs/desktop/install) has the
browser URL and all five asset names. The
[error reference](https://agenc.ag/docs/desktop/troubleshooting#installation-errors)
includes every script message, HTTP status and user action. Those public
guides contain no maintainer configuration or owner records.

Updating from 0.1.6 is manual because the public feed does not offer 0.1.7.
Quit first. On Windows uninstall in Settings > Apps. On macOS move the old
app to the Trash. Then run the corresponding invitation command. Linux deb
upgrades with the command; AppImage users download the new file. Keep the
data folder so chats, settings and keys stay.

### Packaged tests over CDP

Set both `AGENC_ALLOW_NON_MAIN_BUILD=1` and `AGENC_TEST_CDP=1` when compiling a throwaway test build. Keep the throwaway setting when packaging it. This build accepts remote debugging and preserves CDP arguments across an update. Release packaging rejects its compiled switch record.
