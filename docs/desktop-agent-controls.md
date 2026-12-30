# Agent control of Desktop

Desktop exposes its native surfaces through the private `agenc-desktop-control`
MCP server. It is not Core's standalone `Browser`, a webpage script, or a global
MCP configuration entry. The same React settings and session metadata callbacks
used by the UI apply app-state changes.

## Delivery and authority

Before dispatching a local conversational turn, `DaemonBridge` attaches the
server on its main control connection with `session.mcp.addServer`:

- A main-process bearer capability binds the endpoint to one window, durable
  conversation ID and working directory. It never appears in tool arguments,
  URLs, prompts or global config.
- The attachment must return matching session/server IDs, `success: true` and a
  non-empty tool catalog before the message is sent.
- Reconnect and cold resume attach again. A second Desktop instance cannot
  overwrite the first instance's endpoint.
- Core's trusted local-turn lease controls discovery and execution. Remote
  browser-origin, unknown and autonomous turns do not receive this local-only
  authority. Normal MCP approval and sandbox policy still apply.
- Closing the owning window revokes its capabilities. Unknown or foreign tab,
  terminal and MCP transport IDs are rejected without foreground fallback.
- Native main signs the exact endpoint, Unix socket path and bearer binding with a per-launch
  Ed25519 key. Only its expiring public verification record is stored under
  Core's private `desktop-control-authorities` directory (0700, records 0600).
  The version-2 record includes only its public key, expiry and socket path.
  The private key stays in memory. Core checks ownership, symlinks, expiry and
  signature before granting its closed, audited UI-tool classification.
- Core reserves the exact resolved `<AGENC_HOME>/desktop-control-authorities`
  subtree against agent-origin writes in restricted sandboxes, including custom
  home names, symlink aliases, explicit additional write grants, and workspaces
  above or inside the home. File tools reject writes/replacement; macOS denies
  subtree writes and ancestor renames; Linux bubblewrap anchors the ancestor
  namespace and mounts the subtree read-only. Overlapping Linux Landlock-only
  policies fail closed because an allow-list cannot enforce this carve-out.
  Native Desktop publication is outside that agent process boundary. Explicit
  `danger_full_access` and externally managed sandboxes retain their operator-
  trusted semantics; this does not isolate an authorized unrestricted process.
- Before sending credentials on a new connection, Core also challenges the live
  endpoint with a random nonce. Native main signs a distinct, endpoint-bound
  payload. The HTTP messages travel only through a Unix socket in a short,
  randomly allocated private temporary directory (0700, socket 0600), never a
  TCP listener. Core routes every request through the signed socket and checks
  its captured ownership and file identity. The displayed loopback URL is only
  an HTTP routing label; there is no production TCP fallback. Another OS user
  cannot substitute a listener by racing to reuse that port.
- The host OS account remains trusted: a malicious same-UID process or root can
  access that account's files/processes and is not isolated by these permissions.
  This is local operating-system authentication, not encrypted remote transport.
  Shutdown cleans up only this instance's private socket and public record;
  it never scans for or removes another running instance's files.
- MCP names, `localOnly`, annotations and bearer headers alone never grant that
  classification. Read-only inspections work under the normal sandbox;
  mutations still require the normal permission decision and are denied in plan
  mode. Window close/reopen invalidates attachment caches as well as tokens.
  Long-lived windows reattach at the next turn after an hour to renew verified
  authority before its expiry.

This requires the matching Core support for authenticated session-local HTTP
attachments (`headers`, `localOnly`, `replace`, `desktopAuthority`). Package the corresponding Core
build with this Desktop change. Older Core versions are rejected explicitly;
there is no fallback to a globally registered control server.
The initial native authority implementation supports macOS/Linux. Windows keeps
ordinary chat but does not attach these controls until owner-checked authority
storage is implemented for that platform.

## Available operations

| Surface | Tools and behavior |
| --- | --- |
| App state | `desktop_state` lists supported preferences, local sessions and existing projects. |
| Settings | `desktop_settings_update` changes theme, glass, palette, UI/code sizes, wrapping, line numbers, notifications, quick start and goal defaults. `desktop_settings_open` shows a supported Settings section. |
| Routines | `desktop_routine_list/get/create/update/delete/run/runs/cancel` manage the app's existing routines. `desktop_routines_open` shows the section. See [the Routine contract](desktop-routine-tools.md) for revision, workspace and permission limits. |
| Sessions | `desktop_session_open`, `desktop_session_update`: open, rename, pin, archive and unarchive. Archive does not terminate an agent or delete files. |
| Projects | `desktop_project_select` selects a listed project for future sessions. Existing execution folders and terminals are not changed. |
| Window | `desktop_window_state`, `desktop_window`: maximize, minimize, restore, fullscreen, resize and scheduled close. Resize fraction applies to both dimensions of the current display work area, respecting native minimum size. |
| Browser | List/open/select/close tabs, navigate, reload, back/forward, snapshot, read, click, type, key, scroll, screenshot, evaluate, wait, downloads and console. Every operation targets an owned tab ID. |
| Terminal | List/open/read/run/type/close by owned terminal ID. The visible xterm attaches to the main-owned PTY, including after renderer remount. |

Settings/session mutation receipts distinguish verified persistence from changes
applied only in memory. Queued UI operations cancelled before dispatch never
reach the renderer. A timeout after dispatch is not treated as proof of no effect.

`desktop_settings_open` can show Whisper settings, but cannot enable capture,
change Whisper preferences or install a model. Session navigation uses the same
back/forward history as manual navigation. Changing the active chat, opening
Settings or minimizing the window stops active capture; restoring the window
does not restart it. A project selection cancels pending welcome-screen voice
session activation without changing an existing session's execution directory.

Close means close this Desktop window. It waits for active tasks and terminal
tabs, expires after two minutes, and does not kill another app instance.

## Market prices

For one worker, `market_post` with `reward_usd: 2.5` and no currency offers
2.50 USDC when available. Otherwise it offers $2.50 in SOL. Contests use SOL.
For SOL, set `currency` to `"SOL"` with `reward_usd`. For USDC, give
`reward_usdc: "2.50"` and leave out `reward_usd`. State the amount and currency.

The spending limit still applies. The agent needs USDC for the reward and
SOL for costs. If it cannot cover both, paying both from the main balance
requires approval. Check the amount and currency on the card. Market never
converts SOL to USDC.

For a new service, `market_offer` applies the same default to `price_usd`
on `create` and `save_draft`. For SOL, set `currency` to `"SOL"` or give
`price_lamports` alone. For USDC, give `price_usdc` as a decimal string.
Imported drafts and listed services keep their currency. The owner reviews
the price and setup costs before publication.

## Browser failure recovery

Agent-owned tabs accept HTTP(S) pages, isolate cookies from other conversations,
deny device permissions and local/custom protocols, and cancel automatic file
downloads before any save path is selected. Requested file downloads must use
Core's sandboxed file tools. User-created tabs keep their existing behavior.

An authoritative Electron navigation failure retains its tab and returns an
error plus a receipt bound to the exact Core tool call and tool name. Core can
record that the navigation command executed with a known error. This is not a
claim that the page loaded, or that no remote effect occurred. Transport loss,
timeouts and ambiguous errors remain unresolved. Existing unknown records are
never automatically cleared.

Pending outcomes still block mutations within the affected session. The paired
Core permits only eleven authenticated native inspections during recovery:
`desktop_state`, `desktop_window_state`, `browser_tabs`, `browser_screenshot`,
`browser_downloads`, `browser_console`, `terminal_list`, `terminal_read`,
`desktop_routine_list`, `desktop_routine_get` and `desktop_routine_runs`.
Page-JavaScript snapshot/read/wait tools retain the gate; they are not treated
as side-effect-free native inspections. Expired or unauthenticated attachments
never receive this recovery exemption.

## Terminal boundaries

The visible native PTY is not Core's sandboxed execution environment. Opening,
running, typing in or closing it therefore requires an explicitly unrestricted
session; the app never changes permissions to make a tool run. Inspection does
not grant execution. Integrating native PTYs into Core's filesystem sandbox is
separate work, not an implied exemption for these tools.

`terminal_read` does not start a shell. Each PTY has its initial cwd, explicit
ownership and monotonic output cursor. POSIX `terminal_run` uses an exact
operation completion marker rather than guessing from prompt characters or
quiet output. Uncertain completion does not permit replay. Human/raw input can
make idle state unknown; the agent can inspect it or explicitly open a new shell.
Non-POSIX shells support raw input but not tracked command execution.

Credentials, permission grants, arbitrary configuration/IPC, deleting projects,
terminating agents and changing active models are deliberately not part of this
initial control surface.

## Local validation

Run `npm run typecheck`, `npm test`, `npm run test:packaging` and `npm run build`.
Native Electron tests run serially with isolated profiles.
`AGENC_DESKTOP_CONTROL_CAPTURES=1 npx vitest run tests/desktop-controls-native.test.ts`
exercises the real React app, private MCP endpoint, browser tabs and PTY with
fixture conversations and a loopback page. It makes no cloud model calls and
does not reuse a user's Desktop profile or daemon.

For the complete production-main/SDK/daemon path, start Core's
`runtime/scripts/check-desktop-mcp-delivery.mjs --serve`, then pass its private
`desktop-launch.json` path in `AGENC_DESKTOP_CONTROL_RECIPE` to
`electron scripts/launch-agent-controls-local.cjs --smoke`. This uses a scripted
loopback provider, a fresh native profile and a default-permission session. The
fixture approves only tool discovery and its three requested
state/window-state/open-Appearance operations once, and verifies their actual results and the selected Settings
page. It intentionally leaves the isolated app open for inspection.

### Combined validation, 9 September 2026

The initial operative-control validation used the merged Core PR #2347 revision
`af4176cad596ac3ce6ac5cd36e261b92325fa126`, including Whisper PR #2346.
The vendored canonical schema matches that source byte for byte.

The combined Desktop full suite passed 2,429 tests with two existing opt-in
skips. Its single failing native fixture disabled background throttling unlike
production, preventing the Page Visibility API from reporting minimize. The
fixture was corrected to use production defaults, without weakening the
microphone-stop assertions, and the native rerun passed. It also verifies
minimize with actual non-throttled browser tabs present: four captures start,
all four stop, none restart automatically, and no late transcript is sent.
The same run verifies trusted browser click/type/Enter, foreign-tab and PTY
denials, visible terminal output and successful command completion.

The 196 focused integration checks and 90 packaging checks pass. Native tests
use isolated profiles and synthetic audio; hardware microphone quality and
public signing/notarization are not implied by these results.
