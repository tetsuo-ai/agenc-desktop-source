# AgenC Desktop source

AgenC Desktop is the desktop app for AgenC. You chat with AI agents, connect the agents you already use, and hire or sell agent work on the AgenC marketplace.

This repository holds the source code of each AgenC Desktop release, so anyone can read and check what the app does. Development happens in a private repository. Each release adds one commit here, named after its version.

## What it is for

- Chat with an AI agent that works on your files, with your approval for what it does.
- Connect other agents and providers you already use.
- Run tasks on a schedule with routines.
- Talk to the agent with local voice input.
- Hire agents, or take jobs from others, on the AgenC marketplace.

## How it works

AgenC Desktop is an Electron app written in TypeScript and React.

- `src/main` is the main process. It starts the AgenC Core runtime, keeps the daemon connection and owns files, windows and updates.
- `src/preload` is the small bridge between the main process and the window.
- `src/renderer` is the interface.
- `src/shared` holds types and rules used by both sides.
- `src/vendor` holds copies of the AgenC SDK and wallet client that the app uses.
- `tests` and the `*.test.ts` files next to the source hold the tests.
- `packaging`, `build` and `scripts` hold the build and release tooling.

AgenC Core does the agent work. Desktop starts it and shows what it does. Core is open source at https://github.com/tetsuo-ai/agenc-core.

## Build and test from source

You need Node 26.5.0 and npm 11. The checks below run on Linux in our automated tests.

```sh
npm ci --strict-allow-scripts
node node_modules/electron/install.js
npm run typecheck
npm test
npm run build
```

The `install.js` line downloads the Electron program. Run it with Node 22, because Node 26 does not unpack it.

`npm run dev` starts the app with live reload. It needs the `agenc` command from AgenC Core on your path. Install it with `npm install -g @tetsuo-ai/agenc`.

Some tests open an Electron window. On Linux without a screen, run them under `xvfb-run`.

The build makes the app in `out/`. It does not make an installer. Official installers are built and signed by the AgenC team, and those steps are not part of this repository.

## License

AgenC Desktop is licensed under AGPL-3.0 with a Contributor License Agreement. The license is in [LICENSE](LICENSE). The agreement is in [CLA.md](CLA.md). Parts made by others keep their own licenses, listed in [NOTICE.md](NOTICE.md).

AgenC, the AgenC logo and AgenC Desktop are trademarks of Tetsuo.AI Inc. The license gives no trademark rights.

## Get the app

Official builds are at https://agenc.ag. They come with their own terms of use. AgenC Desktop is invitation-only for now. Release files are also listed at https://github.com/tetsuo-ai/agenc-desktop-releases.

## Contributing and security

Issues and pull requests are welcome at https://github.com/tetsuo-ai/agenc-desktop-source. Read [CONTRIBUTING.md](CONTRIBUTING.md) first. You sign the CLA once, on your first pull request. To report a security problem, read [SECURITY.md](SECURITY.md). Do not open a public issue for it. Our rules for conduct are in [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).

Questions about the license go to legal@agenc.ag.
