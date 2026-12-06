# Desktop updates

Desktop updates replace the entire signed application, including its pinned,
verified Core and Node runtimes. They do not install a global CLI or update
Core independently. Checking is automatic, and while automatic checks are on a
verified update also downloads by itself; relaunching into it is always the
user's click.

## What the user sees

- **Settings > General > Updates** shows the installed version, the last check,
  a "Check for updates" button, the available version with its release notes,
  download progress, and "Restart and install". Active turns, goal runs and open
  terminal tabs block the restart until they finish; the reason is shown under
  the status. When this copy cannot update itself, the reason is shown there
  too, with what to do.
- **Automatic checks.** The app checks 20 seconds after launch and every six
  hours while "Check for updates automatically" is on (the default). Turning it
  off stops the schedule; "Check for updates" still works. The choice is kept
  in `update-preferences.json` in the user data directory.
- **Background downloads.** While automatic checks are on, a check that finds
  a verified update (scheduled or from the button) starts the download right
  away, with the same verification as a clicked download. Settings shows the
  progress and keeps "Download update" for a retry. A failed background
  download is retried by the next check. With automatic checks off, nothing
  downloads until "Download update" is clicked.
- **Relaunch card.** Once the update is downloaded and verified, a card appears
  in the sidebar just above the profile row: "Relaunch to update" with the new
  version under it. Clicking it, or Enter or Space on it, installs and starts
  the new version, like "Restart and install" in Settings. While a turn, a goal
  run or other work is active it says "Finish active tasks first" and does
  nothing; when the app refuses (open terminal tabs, for example) it shows the
  reason in place of the version. A copy that installs from its download page
  shows "Update available" instead, and the card opens that page.
- **Notifications.** One system notification per version. When the update
  downloads by itself the app says so once it is ready ("AgenC 0.2.0 is ready
  to install", "Relaunch AgenC to finish the update."); if that background
  download fails it announces the version instead ("AgenC 0.2.0 is
  available"). When updates do not download by themselves it announces the
  version when it is found, and again when a clicked download is ready.
  Clicking a notification opens Settings > General. A notification never
  downloads or restarts anything by itself.
- **Profile bar.** While an update is available or downloading, a small icon
  sits at the right of the profile bar; during the download a ring around it
  fills with the progress. Activating it opens General. It steps aside while
  the relaunch card is showing. When the sidebar is hidden, the button that
  shows it again carries a dot and says what is waiting ("Show the sidebar.
  Update available").
- **macOS installs in the app, the way the terminal installer does.** The Mac
  builds are not signed with a Developer ID, so Squirrel.Mac cannot replace
  them. Instead the app downloads the release disk image that the signed
  channel file lists for this Mac, checks its SHA-512 and size, mounts it
  read-only, copies the app out with `ditto` into a hidden
  `.AgenC-update.noindex` folder next to the installed bundle and checks the
  copy. "Relaunch to update" then quits the app; a small helper swaps the
  bundles, starts the new version with the same arguments and environment,
  and removes the old copy once the new one has started. If the new version
  does not start, the helper puts the old copy back and starts it, and that
  version is not tried in the app again.
- **macOS falls back to the download page.** When the app cannot replace
  itself (a folder this user cannot change, such as `/Applications` for a
  standard user, or a copy macOS runs from a temporary location), Settings
  says why and "Download from agenc.ag" opens the download page named in the
  configuration. When any in-app step fails, the app says what happened and
  offers that page for the rest of the session; the sidebar card then reads
  "Update available". Copies from 0.1.6 and earlier only ever open the page.
- Windows and the Linux AppImage download and install in the app.
- **The Linux `.deb` downloads in the app and installs behind the system's
  administrator prompt.** "Relaunch to update" (or "Restart and install")
  stops Core, and the desktop's polkit prompt asks for an administrator
  password ("Authentication is required to install the AgenC update.");
  meanwhile Settings and the card say they are waiting for it. After the
  password the package is installed and a small helper starts the new version
  with the same arguments and environment. Closing the prompt, or a wrong
  password, leaves the update ready with a message saying so, and the next
  click asks again. A desktop that cannot show the prompt (no `pkexec`, or no
  polkit agent running) says so and offers "Download from agenc.ag", which
  opens the Linux download page (`https://agenc.ag/core?platform=linux`, the
  deb feed's `fallbackPage`), for the rest of the session; the page also gives
  the one-line install command. A `.deb` from 0.1.6 or earlier never installs
  in the app.
- A copy unpacked by hand from the AppImage or the `.deb` says it cannot
  update itself, and a development build says updates come with the installed
  release build; each points to agenc.ag for the latest version.

## Security model

1. **Bundled configuration only.** `packaging/desktop-update-source.json` is
   reviewed, checked in and copied into the signed application resources as
   `desktop-update-source.json`. The renderer, the environment and the network
   never supply or override feed URLs. A malformed or tampered file disables
   updates instead of relaxing them.
2. **HTTPS feeds without credentials.** Release feeds are `https://` only, with
   no user info, query or fragment. Test channels (`"kind": "test"`) may use
   plain HTTP to a loopback or private address so a lab can exercise the whole
   flow; a release build refuses them, and the Settings section labels a test
   channel in red.
3. **Signed manifests.** Every channel file (`latest*.yml`, which lists the
   version, file names and SHA-512 digests; electron-builder writes it, or
   `npm run update:mac-channel` for a Mac DMG) is signed offline with an
   Ed25519 key. The raw 32-byte public key is `signingPublicKey` in the
   configuration. Before an update is offered the app fetches the channel file
   and its `.sig` itself through Chromium's network stack, checks the
   signature, and parses the manifest strictly (a numeric major.minor.patch
   with an optional prerelease tag, bare file names, 64-byte digests, at most
   16 files, 64 KiB). It accepts electron-updater's parsed offer only when it
   names the same version and exactly the same files and digests; a
   download-page install makes the offer from the verified manifest itself.
   Anything else is an error that names the release key; nothing is
   downloaded.
4. **Verified downloads.** electron-updater downloads the archive named by that
   manifest and verifies its SHA-512 before it reports `update-downloaded`. A
   digest mismatch is discarded, and the installer can only run after that
   event for the same version.
5. **No downgrades.** The offered version has to be strictly newer than the
   running one in SemVer order (0.2.0 is newer than 0.2.0-rc.1), both in
   electron-updater and in the signed manifest check. A prerelease in a signed
   channel file is offered like any other version.
6. **Platform code signing.** A macOS feed without a download page uses
   Squirrel.Mac, and refuses to arm the updater unless the running bundle
   passes `codesign --verify --strict` and carries a Developer ID Application
   identity (Squirrel.Mac validates the replacement against the running app's
   designated requirement, which an ad-hoc signature pins to one build). The
   Mac feeds therefore name a download page, and the app replaces its own
   bundle instead: it downloads only the disk image the signed channel file
   lists for its architecture, with a size, refuses a SHA-512 or size
   mismatch, mounts it read-only and hidden, checks the disk image's app with
   `codesign --verify --deep --strict`, copies it with `ditto`, and accepts the
   copy only with the running app's bundle identifier and executable, exactly
   the offered version, an intact signature and no quarantine attribute. The
   swap happens after the app quits, from the app's own executable in Node
   mode: a shell would add `PWD`, `SHLVL` and `_` to the environment of the
   version it starts, and the relaunch must not. The helper reads its
   parameters, which include the environment, from a pipe; nothing of it is
   written to disk or to the log. The page URL comes only from the bundled
   configuration, never from the feed. Windows installers are not code signed
   yet; the signed manifest and the SHA-512 check are the trust chain there
   until a certificate exists. Linux AppImage replaces the file in place after
   the same checks.
7. **The `.deb` installs through a root helper, behind the administrator
   prompt.** A `.deb` is recognized by electron-builder's `resources/package-type`
   (`deb`) and by `dpkg-query -S` naming `agenc-desktop` as the owner of the
   running executable; a copy unpacked from the package fails the second check
   and does not update in place. The package ships
   `/usr/lib/agenc-desktop/install-update` (root-owned, like everything dpkg
   installs) and the polkit action `ai.tetsuo.agenc.desktop.install-update`,
   which asks for an administrator password every time (`auth_admin`, never
   kept). The app runs `pkexec --disable-internal-agent` with that helper, the
   downloaded file, the original channel bytes, and the detached signature.
   The helper verifies the signature for the configured Debian channel using
   the public key in the root-owned, packaged `resources/desktop-update-source.json`.
   It reads the allowed version, architecture, size, and SHA-512 from the signed
   manifest. It checks a private copy against these values and checks the package
   name against `agenc-desktop`. It skips an already installed or older version.
   It installs a newer version with `apt-get install --no-remove` (so new
   dependencies come from the system's repositories and nothing is removed),
   and checks that dpkg now lists that version. The new version is started by
   a helper the main process spawns with the launch snapshot, in Node mode like
   the macOS one, because Electron's `app.relaunch()` starts it with
   `no_new_privs`, which Chromium's setuid sandbox cannot run under. The
   helper starts through bash with every descriptor but 0, 1 and 2 closed:
   Node's spawn would otherwise pass on the old copy's sockets (its session
   bus connection, its DevTools port) to the new version.
   electron-updater's own `DebUpdater` install (a synchronous `pkexec` that
   freezes the window, and a second prompt for `apt-get -f` after a dismissed
   first one) is never used, and nothing installs on quit.
8. **Isolated IPC.** Only the trusted main frame of the main window may read the
   update state or trigger check, download and install.
9. **Work is never interrupted.** Install reserves the work gate, re-checks
   Core for active turns, goals and agents, stops the runtime, and only then
   hands over to the installer; failure restores the runtime and reports.

Known limits: a compromised feed host cannot forge a manifest but could keep
serving an old signed one (a freeze); the app does not yet pin a manifest age.
The Windows build has no Authenticode signature, so SmartScreen still warns on
first install.

## Configuration

```json
{
  "schemaVersion": 2,
  "kind": "release",
  "signingPublicKey": "<base64 raw Ed25519 public key>",
  "feeds": {
    "darwin-arm64": { "url": "https://github.com/tetsuo-ai/agenc-desktop-releases/releases/latest/download/", "channel": "latest-arm64",
                      "downloadPage": "https://agenc.ag/core?platform=mac" },
    "darwin-x64":   { "url": "https://github.com/tetsuo-ai/agenc-desktop-releases/releases/latest/download/", "channel": "latest-x64",
                      "downloadPage": "https://agenc.ag/core?platform=mac" },
    "linux-x64":    { "url": "https://github.com/tetsuo-ai/agenc-desktop-releases/releases/latest/download/", "channel": "latest" },
    "linux-x64-deb": { "url": "https://github.com/tetsuo-ai/agenc-desktop-releases/releases/latest/download/", "channel": "latest-deb",
                      "fallbackPage": "https://agenc.ag/core?platform=linux" },
    "win32-x64":    { "url": "https://github.com/tetsuo-ai/agenc-desktop-releases/releases/latest/download/", "channel": "latest" }
  }
}
```

A feed with a `downloadPage` (HTTPS, no credentials or fragment; a query is
kept) is checked like any other, and electron-builder writes no channel file
for it: `npm run update:mac-channel` writes it from the release DMG, which it
lists with its SHA-512 and size. On macOS the app installs that DMG itself
when its bundle can replace itself, and opens the page otherwise or when a
step fails; on other targets the update action opens the page.
A `fallbackPage` (same rules as `downloadPage`) keeps the target in the app
but names where the update is installed by hand when this computer cannot
install it in place: the `.deb` on a desktop without an administrator prompt.
A `null` feed deliberately disables updates for that target. It does not mean
the app checked a server and is current. Every target must be listed. The
AppImage (`linux-x64`) and the `.deb` (`linux-x64-deb`) are separate targets:
one build makes both packages, and each reads its own channel file, because
released AppImages refuse a channel file that lists anything but an AppImage.
Channel names are lowercase letters, digits and dashes; electron-updater turns
them into `latest-arm64-mac.yml`, `latest-x64-mac.yml`, `latest-linux.yml`,
`latest-deb-linux.yml` and `latest.yml`, so one flat directory (a GitHub
release) can serve all five targets without two macOS architectures, or the
AppImage and the `.deb`, overwriting each other. The signing script tells the
targets apart by these names: a Mac channel ends in its architecture and the
`.deb`'s in `-deb`. Two targets
may not resolve to the same manifest file. When any feed is set the public
key is required. The checked-in file points every target at the GitHub release
directory above and carries the release key's public half. The value
`SET-RELEASE-PUBLIC-KEY-BEFORE-PACKAGING` is still refused by every packaging
command, should it ever come back.

## Preparing a release

The procedure is the team's internal release runbook, section 13. In short:

1. The release key exists. The private key never exists as a file.
2. Bump `package.json` and its lockfile to a strictly newer Desktop version.
   Desktop versions are independent of the bundled Core runtime version.
3. Build on each host: the macOS DMGs as usual (runbook step 5), then
   `npm run update:mac-channel -- --arch <arch> --dmg <dmg>` for each, which
   writes that Mac's channel file next to its DMG; then `npm run dist:linux`,
   and `npm run dist:win` on the Linux host. For those two,
   `scripts/build-update-artifacts.mjs` invokes electron-builder once per
   target with publishing disabled and writes to `dist/updates/<target>/`,
   including the channel files, which it never signs. The Linux build writes
   two: `latest-linux.yml` for the AppImage and `latest-deb-linux.yml` for the
   `.deb`, each listing only its own package.
   `DESKTOP_UPDATE_SIGNING_KEY` is refused: the key is not read from a file.
4. On the release Mac: `npm run update:sign -- --keychain <channel files>` reads
   the key from the Keychain at that moment, checks it matches
   `signingPublicKey`, and writes each `.sig`; then
   `npm run update:verify -- --public-key <signingPublicKey> <channel files>`
   must print `ok` for every file.
5. Attach the installers, blockmaps (including the previous release's Windows
   blockmap, so Windows can update differentially) and the Linux and Windows
   channel files (`latest-linux.yml`, `latest-deb-linux.yml`, `latest.yml`)
   with their `.sig` files to one draft GitHub release, check the
   asset names,
   then publish it: only published releases count for `latest/download`, so
   every file is there before any installed copy sees the new channel files.
   Attach the macOS channel files and signatures only once agenc.ag offers the
   new version for macOS: copies from 0.1.6 and earlier, and any copy that
   cannot replace itself, open that page. Newer copies download the DMG the
   channel file lists from the same release, so the DMGs are attached with it.
   The host
   must honour single-range HTTP Range requests (GitHub does): after the first
   in-app update the app downloads only the blocks that changed, one byte
   range per request (multi-range requests are disabled because object stores
   answer them with the whole file). A server that ignores Range produces a
   download whose SHA-512 no longer matches, which the app then discards.
6. Verify the public channel files with `update:verify`, then update from a
   previously installed release: check, notification, download, restart, new
   version, bundled Core readiness and saved sessions on Windows and Linux (the
   AppImage, and the `.deb` with its administrator prompt); on a Mac from
   0.1.7 on, the background download, the "Relaunch to update" card and the
   relaunch into the new version, and from 0.1.6 and earlier a "Download from
   agenc.ag" button that opens a page offering the new version. A `.deb` from
   0.1.6 or earlier has no in-app installer, so it takes the first release with
   one by hand, with the one-line command or the package from agenc.ag.

## Testing the mechanism without publishing

`scripts/serve-update-feed.mjs <directory> [port] [host]` serves a directory
over plain HTTP with no-cache headers and single-range support (a multi-range
request gets the whole file, as object stores answer it). The default port is
8890; 8790 belongs to another local service on the maintainers' machines.
`--github <tag>` answers only the way GitHub serves release assets
(`.../releases/latest/download/<file>` redirects to
`.../releases/download/<tag>/<file>`, which redirects to a one-off asset URL),
so a test channel at
`http://127.0.0.1:8890/tetsuo-ai/agenc-desktop-releases/releases/latest/download/`
proves the app follows both redirects for the manifest, its signature, the
archive and the blockmap. `--rate <bytes per second>` slows the bodies down so
the download progress can be watched.

Build the currently installed version with a `test` configuration whose feeds
point at that server (`http://127.0.0.1:8890/` on the build host, or
`http://10.0.2.2:18764/` from a QEMU guest), build the next version the same
way, sign its channel file with a test key whose public half is in the
configuration, copy the next version's archive, blockmap, channel file and
`.sig` into the served directory, and drive the installed app: check,
notification, download, restart, new version. Tamper with the manifest or the
signature and confirm the app refuses the update with the release-key message.
Test builds label their channel in Settings and are never publishable: a
`test` kind is rejected by the release feed rules.

On macOS give every lab build its own product name, without spaces, and its
own bundle identifier (in the lab checkout's `package.json` and
`electron-builder.yml`, for example `AgenC-Lab` and
`ai.tetsuo.agenc.desktop.updatelab`); for the in-app path sign them with a
development identity (`CSC_NAME` and `mac.type: development`). Squirrel.Mac relaunches the
updated app through Launch Services with no arguments and no environment, so
it opens the default profile of its product name: a lab build named AgenC
would reopen on the owner's real profile. The strict manifest reader refuses
file names with spaces, so "AgenC Update Lab" fails verification. First run
completes only after the Whisper model has downloaded, and on a locked screen
the renderer needs focus emulation to advance
(the team's internal release runbook, section 12).

The macOS in-app path needs no signing identity either: build two lab
versions ad hoc (for example 0.1.7-test.1 and 0.1.7-test.2) with a `test`
configuration whose Mac feed is `http://127.0.0.1:<port>/` with a
`downloadPage` on the same server, write the newer one's channel file with
`npm run update:mac-channel`, sign it with a throwaway key from
`desktop-update-signing.mjs keygen`, and serve the DMG, the channel file and
its `.sig`. Install the older app into a lab folder with `hdiutil attach` and
`ditto`, the way the terminal installer does, never into `~/Applications`,
and start it with `env -i`, its own `--user-data-dir` and `AGENC_HOME`,
`--use-mock-keychain` and a remote debugging port. The update then downloads
in the background, the card appears, and clicking it must bring the newer
version back with the same arguments and environment (`ps eww` on both
processes). Refusals to check: a DMG whose bytes differ, a channel file signed
by another key, a lab folder made read-only (`chmod 555`), and a staged copy
that cannot start (the old copy must come back and start). The lab folder's
name must end in `.noindex` so Spotlight never lists a second AgenC.

The macOS download-page path needs no signing identity, like the Mac
releases. Give the lab configuration's Mac feed a `downloadPage` on the lab
server, build both versions ad-hoc with
`node scripts/build-macos-installer.mjs --arch arm64` (the packager behind
`dist:mac:installer`; in the lab checkout point its `AgenC.app` path at the lab
product name), run `npm run update:mac-channel` on the newer DMG, sign the
channel file with the test key, and install the older version from its DMG.
Launch it with `--inspect=127.0.0.1:<port>` and replace `shell.openExternal` in
the main process with a recorder once the window is up, so "Download from
agenc.ag" is observed without opening a browser. Check the automatic offer,
the indicator, the one notification, the Settings copy, the recorded page URL,
that the feed log shows no request for the DMG, and the refusals: a manifest
signed by another key, an edited manifest, a missing signature, no channel
file.

### The `.deb` in a lab

The `.deb`'s path needs a system where it is installed with dpkg. Build the
two versions on Ubuntu 24.04 (the release host's toolchain; `dist:linux`, or
`build-update-artifacts.mjs --platform linux` with a `test` configuration whose
`linux-x64-deb` feed points at the lab server), sign both channel files with
the test key, install the older `.deb` with `apt-get install ./<file>.deb` in a
fresh Ubuntu container started with `--init` (without an init process nobody
reaps the stopped Core, the app waits for it the whole exit wait, and the
install gives up), and run the app as a normal user under Xvfb with a 700 home.
Start the system D-Bus and `polkitd` so the real `pkexec` and the package's
polkit action are used. A container has no polkit agent, so no dialog can
appear: a polkit rule for this action and that user stands in for the person,
`polkit.Result.YES` for the right password and `polkit.Result.NO` for a wrong
one, and say in the report that the dialog itself was not exercised. Then
check, download, "Restart and install", and confirm that `dpkg-query -W
agenc-desktop` and the reopened app report the new version and that sessions
and settings are still there. With no rule the same container shows the
no-prompt path (`pkexec` exits 127, "No authentication agent found"), and
without `pkexec` the app offers "Download from agenc.ag" from the start. The
real dialog needs a desktop session with a polkit agent (an Ubuntu desktop VM).

Official reference: [electron-builder auto updates](https://www.electron.build/v26/docs/features/auto-update/).
