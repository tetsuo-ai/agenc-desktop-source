# Connections

Settings → Connections has two tabs: **Control this computer** and **SSH**.
This is control of AgenC sessions and tools, not operating-system screen
sharing.

Control this computer holds **Telegram agents** and **Keep this computer
awake**. Pairing a phone or a browser with a QR code is gone: it needed the
AgenC account, which Desktop no longer has (product decision, 2026-11-22), and Core drops
its `remote.*` methods with it. So is the browser window that opened another
computer paired that way.

## Telegram

**Telegram agents** manages several independent agents. Each has a name,
project, instructions, Telegram identity, private account link and lifecycle.
Core contract v2 is required; an older Core produces an upgrade message rather
than silently falling back to the single-connection interface.
The manager uses a viewport-clamped 1000×680px desktop layout with a title-only
header, sidebar Settings link, and grouped account/start-stop actions. Normal
running, stopped and setup views fit without panel scrolling on desktop; small
windows and unusually long content retain scrolling rather than clipping controls.

1. Choose **New agent**, enter a name and project, then paste the token obtained
   from **BotFather**. Instructions are optional.
2. Open the five-minute Telegram link or scan its QR code, and tap Start in
   Telegram. Check the displayed account and confirm it locally in Desktop.
3. Choose **Start agent** when ready. **Stop agent**, token replacement, account
   relinking and removal affect only that agent. Stopping Telegram access does
   not cancel an active Core task; `/cancel` is an explicit separate action.

There is no manually entered numeric owner ID. Core derives the immutable account
ID from the one-time challenge and requires local confirmation. Challenges
expire, cannot be replayed, and cannot execute prompts before confirmation. Each
credential is held separately in Core's native secure store. If secure storage
is unavailable, setup fails; there is no plaintext fallback. Windows, Linux and
macOS use the same contract with their respective credential storage backend.

Only direct private messages from the confirmed account are accepted. Groups,
forwarded messages and other accounts are ignored. `/new`, `/status`, `/cancel`
and ordinary prompts are supported. Queued messages from before activation are
not executed. Instructions seed each isolated Core session without changing
tool permissions; approvals remain on the host. Removing an agent disconnects
it and deletes its local credential and binding, not its Telegram identity or
active Core tasks. Tests use fake transport and credentials; they do not create
or activate real Telegram agents.

## SSH

SSH is separate from the local Desktop daemon. It uses the
system OpenSSH client and the user's existing SSH key/agent/configuration. Host
key checking is strict: a new or changed fingerprint must be verified using the
system SSH client before AgenC connects. No passwords/private keys are stored in
the Desktop host catalog. Per-host clients and per-turn connections isolate
control traffic and avoid blocking cancellation behind a streaming turn.

The remote machine needs Core running and its new authenticated
`agenc daemon proxy --stdio` helper available. The helper reads the remote
machine's local daemon cookie itself; it never transmits that cookie over SSH.
Windows uses `ssh.exe` and Core's named pipe; Unix systems use their local socket.
The saved host profile's optional **Core home** field selects a Desktop-managed
daemon when it is separate from the SSH account's default Core home. It is
encoded as a validated argument, never interpolated into a shell command.
On Windows, local Core scripts are launched by native `node.exe`; the verified
installer wrapper is decoded without running `cmd.exe` or PowerShell.

## Lifecycle and power

Keep awake is opt-in and uses Electron's cross-platform `prevent-app-suspension`
blocker only while at least one Telegram agent is enabled (including
account-link polling). Stopping one agent does not release it while another
remains active. It is released when all agents are stopped, or on quit. It
cannot promise operation with a closed laptop lid, power loss, or a stopped
Core process.

Closing a window with Telegram agents started here offers **Keep running**
(minimize) or **Stop agents and close**, on all platforms. Quitting stops the
agents this Desktop instance started and its owned daemon. It does not silently
install an OS background service or stop an externally managed daemon.
Standalone Core service deployment is a separate operator choice.

## Verification boundaries

Telegram multi-agent follow-up, 2026-09-06: Desktop typecheck and all 69 tests
across seven focused suites passed, including three isolated Electron behavior
suites. Core passed 37 focused tests, 12 protocol tests, two SDK registry/mapping
checks and runtime/test-support typechecks. Core and Desktop builds passed.
Actual isolated-daemon checks verified authenticated v2 RPC and corrupt metadata
recovery without Telegram traffic. The full SDK suite still has an unrelated
macOS `/tmp` versus `/private/tmp` endpoint assertion failure.

The existing local development app was gracefully restarted with the newly built
Core after checking zero active turns, approvals, elicitations, drafts, browser
devices, pairing invitations or enabled Telegram access. Real Desktop IPC
returned v2 multi-agent capabilities and an empty catalog; the new manager was
opened and checked for overflow. Browser access remained stopped. The previous
Desktop output is retained in a temporary backup. No real token was read or
entered, and no release, server deployment or native Windows/Linux acceptance
test was performed.

- Core: hermetic dispatcher, Telegram owner filtering, and stdio proxy tests.
- Desktop: types, strict IPC/response validation, transport tests, and isolated
  Electron UI behavior tests, including macOS/Linux/Windows platform fixtures,
  four themes and narrow widths. No real provider calls or credential reads.
- A CI matrix covers macOS, Linux and Windows runners for the portable contracts.
  Adding this workflow does not mean it has already run. Native Windows 11/Linux
  installation and real Telegram/SSH end-to-end acceptance remain distinct
  from mocked platform/UI coverage.
