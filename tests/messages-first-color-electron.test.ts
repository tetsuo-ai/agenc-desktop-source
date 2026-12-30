import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { measureInLook } from "./helpers/look-page.js";

it("draws nothing of Messages before its theme is known, then the background its pane already had", async () => {
  const sheet = ["look/tokens.css", "messages/messages.css"].map(name => readFileSync(new URL("../src/renderer/src/" + name, import.meta.url), "utf8")).join("\n").replace(/^@import.*$|^@font-face.*$/gm, "");
  type Pages = { before: { page: number[]; body: string; scheme: string }; body: string; pages: Record<string, number[][]> };
  const { page } = await measureInLook<Pages>(String.raw`
    import { followMessagesTheme } from './src/renderer/src/messages/theme.ts';
    import { INTERFACE_COLORS } from './src/renderer/src/interfaceColors.ts';
    import { messagesBackground, messagesTheme } from './src/shared/messages.ts';
    const dot = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    const rgba = (color) => { dot.clearRect(0, 0, 1, 1); dot.fillStyle = color; dot.fillRect(0, 0, 1, 1); return [...dot.getImageData(0, 0, 1, 1).data]; };
    window.measure = async () => {
      const frame = document.body.appendChild(document.createElement('iframe')), inside = frame.contentDocument, root = inside.documentElement;
      inside.head.appendChild(inside.createElement('style')).textContent = ${JSON.stringify(sheet)};
      const css = () => frame.contentWindow.getComputedStyle(root), body = () => frame.contentWindow.getComputedStyle(inside.body).opacity;
      followMessagesTheme(root);
      const before = { page: rgba(css().backgroundColor), body: body(), scheme: css().colorScheme }, pages = {};
      for (const mode of ['light', 'dark']) for (const { id } of INTERFACE_COLORS) for (const layout of ['look', 'classic']) for (const material of ['flat', 'glass']) {
        const theme = messagesTheme([mode, id, layout, material].join(':'));
        root.dataset.messagesTheme = theme;
        await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
        pages[theme] = [rgba(messagesBackground(theme)), rgba(css().backgroundColor)];
      }
      return { before, body: body(), pages };
    };
  `, { page: "" });
  expect(page!.before).toEqual({ page: [0, 0, 0, 0], body: "0", scheme: "light" });
  expect(page!.body).toBe("1");
  expect(Object.keys(page!.pages)).toHaveLength(40);
  for (const [theme, [pane, drawn]] of Object.entries(page!.pages)) expect(drawn, theme).toEqual(pane);
}, 60_000);
