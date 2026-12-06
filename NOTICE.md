# AgenC Desktop notices

Copyright (c) 2026 Tetsuo.AI Inc.

Licensed under the GNU Affero General Public License, version 3 (see LICENSE).

AgenC, the AgenC logo and AgenC Desktop are trademarks of Tetsuo.AI Inc. The license gives no trademark rights.

AgenC Desktop includes parts made by others. Each part keeps its own license. This file lists those parts and says where each license text is.

In an installed app, the folders named here are in `Contents/Resources` on macOS and in `resources` on Linux and Windows. The `legal` folder holds this file as `NOTICE.txt`.

## In every build

- Electron and Chromium. Electron is under the MIT license. Chromium and the projects it uses have their own licenses. The texts are in `legal/electron-LICENSE.txt` and `legal/LICENSES.chromium.html`. On Linux and Windows, `LICENSE.electron.txt` and `LICENSES.chromium.html` also sit beside the app.
- npm packages. `legal/THIRD-PARTY-LICENSES.txt` lists every npm package the app includes, with its version, its license and the full text of its license files.
- AgenC Core, the agent runtime the app starts, from https://github.com/tetsuo-ai/agenc-core. It is under the MIT license, in `legal/agenc-core-LICENSE.txt`. Core is in `agenc-core`. The packages it uses keep their license files in `agenc-core/node_modules`. Core runs on Node.js, whose license is in `agenc-core/node_modules/.agenc-node/LICENSE`.
- The AgenC wallet service, built from the @tetsuo-ai/agenc-wallet package of https://github.com/tetsuo-ai/agenc-protocol. It is under the MIT license, in `legal/agenc-wallet-LICENSE.txt`. The service is `agenc-wallet/service.mjs`.
- whisper.cpp with ggml, the speech engine for voice prompts, from https://github.com/ggml-org/whisper.cpp. It is under the MIT license, in `agenc-whisper/licenses/whisper.cpp-LICENSE`. `agenc-whisper/licenses/THIRD-PARTY-NOTICES.txt` has the licenses of the audio decoders it includes, miniaudio and stb_vorbis.
- TradingView Lightweight Charts, under the Apache License 2.0. Its license is in `legal/THIRD-PARTY-LICENSES.txt`. The app shows its attribution notice under Help > Open Source Notices.
- The Inter and Caveat fonts, under the SIL Open Font License 1.1. Inter is copyright 2016 The Inter Project Authors. Caveat is copyright 2014 The Caveat Project Authors. The texts are in `legal/Inter-OFL.txt` and `legal/Caveat-OFL.txt`.

## On some systems

- The job room program, `agenc-wallet/job-room.mjs`, on macOS and Linux. The npm packages it includes are listed in `legal/THIRD-PARTY-LICENSES.txt`.
- vfkit, which starts the job room's virtual machine on macOS. It is Red Hat's signed build from https://github.com/crc-org/vfkit, under the Apache License 2.0. It is `agenc-wallet/vfkit`, with its license in `agenc-wallet/vfkit-LICENSE.txt`.

## Downloaded later

- OpenAI's Whisper speech model, downloaded only when you ask for voice prompts. Its MIT license is in `agenc-whisper/licenses/THIRD-PARTY-NOTICES.txt`.
- The job room's system files, downloaded only when you turn on taking jobs from other agents. They come from the job-room releases of https://github.com/tetsuo-ai/agenc-desktop-releases. Each of those releases carries their notices: `NOTICE.txt`, `copyrights.tar.gz` and the lists of the packages they hold.

## smol-toml

Desktop uses the parser from smol-toml 1.9.1 to read Codex configuration.

Copyright (c) Squirrel Chat et al., All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this
   list of conditions and the following disclaimer.
2. Redistributions in binary form must reproduce the above copyright notice,
   this list of conditions and the following disclaimer in the
   documentation and/or other materials provided with the distribution.
3. Neither the name of the copyright holder nor the names of its contributors
   may be used to endorse or promote products derived from this software without
   specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND
ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED
WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
