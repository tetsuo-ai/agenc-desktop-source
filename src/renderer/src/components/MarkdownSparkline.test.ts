import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Markdown } from "./Markdown.js";

const render = (text: string) => renderToStaticMarkup(createElement(Markdown, { text }));
const bars = "▁▂▃▄▅▆▇█";

describe("markdown sparklines", () => {
  it("renders all eight levels with uniform widths and gaps on a shared baseline", () => {
    const html = render(bars);
    expect(html).toContain('class="md-sparkline" style="width:38px"');
    expect(html).toContain('viewBox="0 0 38 28"');
    expect(html).toContain('<line class="md-sparkline-baseline" x1="0" y1="27.5" x2="38" y2="27.5"></line>');
    const paths = [...html.matchAll(/<path d="([^"]+)"><\/path>/g)].map(match => match[1]);
    expect(paths).toHaveLength(8);
    for (let index = 0; index < 8; index++) {
      const x = index * 5;
      const top = 27.5 - (index + 1) * 3;
      expect(paths[index]).toBe(`M${x} 27.5V${top + 0.75}Q${x} ${top} ${x + 0.75} ${top}H${x + 2.25}Q${x + 3} ${top} ${x + 3} ${top + 0.75}V27.5Z`);
    }
  });

  it("keeps the source text available for copying and screen readers without duplicate SVG speech", () => {
    const html = render(bars);
    expect(html).toContain(`<span class="visually-hidden">${bars}</span>`);
    expect(html).toContain('aria-hidden="true" focusable="false"');
    expect(html.replace(/<[^>]*>/g, "")).toBe(bars);
  });

  it("preserves surrounding text and handles multiple runs at the three-character threshold", () => {
    const text = "NVDA: as of 2026-09-25, last close 225.07 USD\n▁▄█ then █▂▁ done";
    const html = render(text);
    expect(html.match(/class="md-sparkline"/g)).toHaveLength(2);
    expect(html.replace(/<[^>]*>/g, "")).toBe(text);
  });

  it("renders runs inside emphasis, links, and table cells", () => {
    const html = render(`**${bars}** [${bars}](https://example.com)\n\n| Trend |\n| --- |\n| ${bars} |`);
    expect(html.match(/class="md-sparkline"/g)).toHaveLength(3);
    expect(html).toContain('<strong><span class="md-sparkline"');
    expect(html).toContain('rel="noreferrer noopener"><span class="md-sparkline"');
    expect(html).toContain('<td style="text-align:left"><span class="md-sparkline"');
  });

  it("leaves mixed inline code and both plain and highlighted fenced code as text", () => {
    for (const text of [`\`trend ${bars}\``, `\`\`\`\n${bars}\n\`\`\``, `\`\`\`typescript\nconst trend = "${bars}";\n\`\`\``]) {
      const html = render(text);
      expect(html).not.toContain("md-sparkline");
      expect(html).toMatch(/<(?:code|pre)[\s>]/);
      expect(html.replace(/<[^>]*>/g, "")).toContain(bars);
    }
    expect(render(`\`trend ${bars}\``)).toContain(`<code class="inline">trend ${bars}</code>`);
    const mixed = render(`${bars} \`trend ${bars}\` ${bars}`);
    expect(mixed.match(/class="md-sparkline"/g)).toHaveLength(2);
    expect(mixed).toContain(`<code class="inline">trend ${bars}</code>`);
  });

  it("renders a pure backtick sparkline without the code color or box", () => {
    expect(render(`\`${bars}\``)).toBe(render(bars));
    expect(render("`▁▂` ")).toContain('<code class="inline">▁▂</code>');
  });

  it("uses theme text tokens, a readable height and a thin baseline", () => {
    const css = readFileSync(new URL("../../styles.css", import.meta.url), "utf8");
    const container = css.match(/\.md-sparkline \{([^}]+)\}/)![1];
    expect(container).toContain("height: 1.75em");
    expect(container).toContain("color: color-mix(in srgb, var(--text) 72%, transparent)");
    expect(container).not.toMatch(/border|background|red|green|error|success/);
    expect(css).toMatch(/\.md-sparkline-baseline \{[^}]*stroke-width: 1;[^}]*vector-effect: non-scaling-stroke;/);
  });

  it("leaves single blocks, pairs, and other block elements alone", () => {
    const text = "▁ ▄█ ▇▂ ▀▉▊▋▌▍▎▏";
    const html = render(text);
    expect(html).not.toContain("md-sparkline");
    expect(html.replace(/<[^>]*>/g, "")).toBe(text);
  });
});
