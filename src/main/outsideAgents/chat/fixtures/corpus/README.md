# Outside agent replays

Each JSONL file contains incoming messages from one Linux CLI session on 2026-11-17. Each session ran in a temporary home and project containing `seed.txt`. Account notifications, local paths and unrelated session metadata were removed. The adapter tests match RPC replies to the new client request IDs on replay.

| Agent | CLI version | Model | Recorded turns |
|---|---|---|---:|
| Claude Code | 2.1.321 | Haiku 5.5, low effort | 11 |
| Codex | 0.169.0 | gpt-6-luna, low effort | 11 |
| OpenCode | 1.19.6 | opencode/big-pickle, free | 10 |

Each agent answered short messages, read and edited a file, created a file, listed files, ran a command, encountered a missing file, requested permission and received a cancellation. The two `sign-in-error` files capture prompts in fresh homes without credentials. Claude Code used its stdio permission channel during recording. The replay passes those requests to the same permission handler used by Desktop.

Run `npx vitest run src/main/outsideAgents/chat/corpus.test.ts`. Each recording runs once unchanged and once with extra fields and unfamiliar events. The tests compare the turn model with the CLI's text, expected step kinds, denied asks and recorded ending.
