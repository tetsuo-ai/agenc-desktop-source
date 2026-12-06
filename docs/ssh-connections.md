# SSH Connections

Settings → Connections → SSH connects Desktop to Core already running on a
remote computer. Add a name, an OpenSSH alias or `user@host`, and an optional
port. An optional absolute remote Core home selects a separate daemon, such as
Desktop's private Core data directory; blank uses the SSH account's default.
Core's executable still needs to be installed in the remote account's PATH.
Connect, choose a remote task, read its transcript, send a message, stop a
turn, and respond to observed permission requests with Allow once or Deny.
Removing a host disconnects it and deletes only its saved connection metadata.

Desktop uses the system `ssh`/`ssh.exe`, existing SSH configuration, and the OS
SSH agent. Host-key verification is strict and noninteractive. Unknown or changed
keys remain blocked until the user verifies them using their system SSH setup.
No private keys, passwords, account tokens, or daemon cookies are saved by this
feature or exposed through preload. Its local catalog contains only host IDs,
labels, target aliases/hostnames, optional ports, and optional Core home paths.

The remote command is `agenc daemon proxy --stdio`, optionally followed by
`--home-b64` and one canonical base64url-encoded absolute path. Paths never enter
remote shell syntax. The helper validates UTF-8, size, absolute path semantics on
the remote OS, and controls before scoping AGENC_HOME to that invocation.
It requires the Core
source change adding that command, and a running remote daemon. It works over
the remote daemon's existing Unix socket on macOS/Linux or named pipe on Windows
11. The proxy reads its own local daemon cookie and injects it only into the
local initialization request. The cookie never travels back to Desktop.

The proxy exposes a narrow RPC allowlist for task list/attach/detach, transcript,
snapshot, message send, turn cancellation, and tool approve/deny. It cannot vend
credentials or modify provider/auth settings. Requests and responses are limited
to 1 MiB per frame, buffers to 4 MiB, and pending requests to 64. The SSH process
receives only an explicit environment allowlist needed by OpenSSH; provider and
account secrets, Node preload settings, SSH askpass programs, and agent forwarding
are excluded. Arguments never pass through a local shell, and the remote command
contains only fixed literals and an optional shell-neutral encoded path.
Each host has an isolated control client and lifecycle. Each active send opens
a separate SSH turn client, leaving history, approvals, and cancellation on the
control client; losing/disconnecting the host closes its turn clients too.

Sending uses one client message ID and never replays automatically after a
disconnect. The UI reconciles that ID against the transcript; uncertain delivery
keeps the draft disabled until it is observed or the user clears the unconfirmed
draft. Permission controls are populated only from `event.permission_request`,
not ordinary tool-start events. Core has no generic pending-approval query;
prompts that predate attachment depend on daemon notification replay.

The local implementation has transport/manager tests using mocked SSH processes,
and Core has hermetic proxy tests using in-memory streams. No real SSH connection,
remote host key change, daemon activation, or package publication is performed by
those tests. A full three-OS SSH integration exercise remains a release check.

On Windows, local Core CLI invocations use native `node.exe` plus literal script
arguments, or a verified `.exe`. The current byte-canonical Core installer `.cmd`
wrapper is translated into its declared Node/runtime paths without executing a
shell. Unknown batch/PowerShell wrappers fail closed. Packaged Core's private Node
is preferred through its launch PATH; Electron is never used as the Node binary.

Integration: `registerSshIpc({userDataPath, isTrustedSender?})` registers the narrow
IPC API and returns a manager to close before app shutdown. Spread
`createSshApi(ipcRenderer.invoke.bind(ipcRenderer))` into the existing preload API.
Render `<SshConnections />` in the Connections SSH tab.
