# Local routines

Routines is directly below New session in the sidebar. The overview and centered editor follow the supplied reference layout, with a custom orbit/play SVG, eight developer templates, neutral focus styles, and four-theme/responsive coverage.

## Supported behavior

- Create, edit, delete, pause/resume, run now, cancel an active run, and inspect its history.
- Manual, hourly, daily, weekday, weekly, and custom five-field cron schedules. Core owns execution and persistence; Desktop does not run a scheduling loop.
- Times use the Core process timezone. Missed occurrences are not replayed on restart. A routine does not overlap itself. Editing affects future runs, not the active execution snapshot.
- Name, description, instructions, an existing project folder, Core default or a model available for the configured provider, and a permission mode: Read-only, Approve edits automatically or Bypass permissions, the modes a session can be given. The list shows each routine's mode. Saving a Bypass routine trusts its folder, as picking Bypass for a chat does.
- Background desktop completion notifications respect both the routine preference and the app-wide notification setting. No historical notification replay.
- Each run has a fresh Core session. Permission requests are answered explicitly in the existing session permission UI.
- Run inspection is read-only: opening history does not cold-resume an agent or send a prompt. Routine ownership survives sidebar navigation and app restart. A deleted routine's already-opened transcript remains readable.
- A failed cancellation that cannot prove execution stopped fences new runs and deletion. Restarted in-flight runs become interrupted and are excluded from Core's generic agent recovery replay.

The UI intentionally does not offer cloud execution, webhook/API triggers, per-routine connector selection, worktrees, auto-fixing PRs, email, Slack, or mobile notifications. Those controls would claim unsupported behavior. Templates requiring `gh` say so and do not authenticate accounts, post comments, or publish releases. Draft routine prefills an editable form; it does not spend a model call or schedule anything until Create.

## Contract

Core protocol 1.10 introduces `routine.capabilities`, `list`, `get`, `create`, `update`, `delete`, `run`, `runs`, and `cancel`. `routine.updated` is an opt-in invalidation, not a prompt/result broadcast. Desktop uses a dedicated RPC connection and refreshes from invalidations, not periodic health polling.

Core stores a private, atomic, bounded `routines/routines-v1.json` under its own home: up to 100 routines and 50 runs per routine. Optimistic update/delete guards use `expectedUpdatedAt`; run transitions do not change configuration revisions. The source directory is bound to its canonical directory identity. Clients cannot supply runtime credentials or arbitrary execution options. Core decides a routine's permission mode from who asks, never from the request: the chat behind a model's routine tool call gives at most its own current mode, on the connection that holds that chat, and the Routines screen may pick any mode a session could use, on a connection that declares the operator role and holds no chat. A client that does not negotiate `routine.permissionModes.v2` keeps the original two-mode contract and does not see wider routines.

`routineOpenSession` is a Desktop-only bridge operation. It checks routine/run ownership, attaches only an active run, uses Core's actual runtime settings, and reads terminal history without starting an agent. Global chat defaults are never authority to approve a routine permission request. Model, permission, prompt, and dead-session recovery paths are also guarded independently of the visible composer.

Canonical types and schema are generated from Core. The SDK and private-runtime
source pins identify the published Core source commit containing these additions.
A source commit is not a published or signed runtime release; release artifacts
must still be built and attested against that exact commit.

## Verification

Focused tests cover schedule serialization, Core persistence/scheduling/recovery, dispatcher and actual runner lifecycle, permission/cancellation authority, a real Unix SDK-to-Core round trip, IPC validation, all editor actions, notification races, keyboard navigation, draft preservation, read-only run inspection, and four themes at wide/narrow viewports. Main/preload/renderer typechecks and the full builds pass.

Local deployment on 2026-09-06 used an isolated Core build with all 5,432 source files hash-verified. An additional isolated test ran the compiled daemon through CRUD, scheduling, stale-write rejection, intentional unconfigured-provider failure, and history. No test routines remain in the user's profile.

Live verification confirmed the sidebar order, eight templates, capabilities, all six schedule controls, notification tab, discard confirmation, and an error-free return to the overview. AgenC was restarted only after an idle guard reported no turns, permissions, drafts, queues, goals, attachments, or dialogs.

An operator-local recovery backup retains the previous generated Core `dist`,
private configuration, source provenance, and promotion hashes. Its private
location and contents are intentionally not published. Do not restore a backup
over a running daemon. This was a local deployment only; no packages or releases
were published.
