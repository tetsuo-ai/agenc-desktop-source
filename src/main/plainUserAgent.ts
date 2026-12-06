/**
 * The browser identity every site sees: the app's pages, link previews and the
 * in-app browser.
 *
 * Electron's default names the app, its version and Electron
 * (`AgenC/0.1.17 ... Electron/33.4.11`), so every site the app fetches or shows
 * learns which app and which build is asking. This is the same string a plain
 * Chrome of the same major version sends, which keeps sites working and says
 * nothing about AgenC.
 */

const PLATFORM_TOKENS: Readonly<Record<string, string>> = {
  darwin: "Macintosh; Intel Mac OS X 10_15_7",
  win32: "Windows NT 10.0; Win64; x64",
};
const LINUX_TOKEN = "X11; Linux x86_64";

export function plainUserAgent(
  chromeVersion: string = process.versions.chrome ?? "",
  platform: string = process.platform,
): string {
  const major = /^(\d+)/.exec(chromeVersion)?.[1] ?? "131";
  const system = PLATFORM_TOKENS[platform] ?? LINUX_TOKEN;
  return `Mozilla/5.0 (${system}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
}
