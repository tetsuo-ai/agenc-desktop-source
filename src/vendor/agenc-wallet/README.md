# AgenC wallet client (vendored)

The dependency-free client half of `@tetsuo-ai/agenc-wallet`, copied from
`agenc-protocol/packages/agenc-wallet/src/client` by
`scripts/vendor-agenc-wallet.mjs`. `VENDORED.json` records the version and a
hash of every file.

Do not edit these files here. Change them in agenc-protocol and run the script
again; `node scripts/vendor-agenc-wallet.mjs --check` fails when this copy and
the package differ.

What is here: the wire types, a socket client, money formatting and the four
agent tools (find, hire, status, review). What is not here: keys, transaction
building, or anything that talks to a chain. That is the wallet service, which
this app runs as a separate process and never loads.

- `types.ts`, `protocol.ts`, `format.ts` are plain TypeScript and are safe to
  import from the renderer.
- `socket-client.ts`, `tools.ts` and `index.ts` use `node:net` and belong to
  the main process only.
