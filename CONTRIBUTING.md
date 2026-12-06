# Contributing to AgenC Desktop

Thank you for wanting to help. This page says what we can take and how.

## License and CLA

AgenC Desktop is under the GNU Affero General Public License, version 3 (AGPL-3.0). You license your contribution under AGPL-3.0. Through the CLA you also let Tetsuo.AI Inc. license it under other terms, including commercial ones.

Every contributor signs the [Contributor License Agreement](CLA.md) once. You do it on your first pull request. A check posts a comment. Reply with this sentence:

> I have read the AgenC Desktop CLA and I hereby sign it.

We cannot merge a pull request until the check passes. You keep the copyright in your work.

## Ways to help now

- Report a bug. Say what you did, what you saw and what you expected.
- Suggest a change. Say what problem it solves.
- Check the code and tell us what you find.

Use the issue forms at https://github.com/tetsuo-ai/agenc-desktop-source/issues. Search first, in case it is already reported.

Do not report a security problem in an issue. See [SECURITY.md](SECURITY.md).

## Pull requests

Open an issue first for anything large, and wait for a reply. Small fixes can go straight to a pull request. Then:

1. Make a branch from `main`.
2. Keep the change small and about one thing.
3. Add or update a test for it.
4. Run the checks below. They must pass.
5. Fill in the pull request form.
6. Sign the CLA when the check asks.

This repository gets one commit per release, made from our private development repository. So we do not merge your branch as it is. We bring the change into the private repository, and it appears here in the next release.

## Set up and check

You need Node 26.5.0 and npm 11.

```sh
npm ci --strict-allow-scripts
node node_modules/electron/install.js
npm run typecheck
npm test
npm run build
```

The `install.js` line downloads the Electron program. Run it with Node 22, because Node 26 does not unpack it.

Run one test file with `npx vitest run path/to/file.test.ts`.

## Code style

- TypeScript, strict mode. Match the style of the file you edit.
- Write short names and short sentences in comments.
- Test values must be plainly made up. Never put a key, token, wallet secret or personal address in code or tests. Use values such as `example.test`, `a`-repeated strings or `AGNC-XXXXX-XXXXX-XXXXX-XXXXX`.
- Do not add a dependency without saying why in the issue.

## Conduct

Everyone here follows the [Code of Conduct](CODE_OF_CONDUCT.md).
