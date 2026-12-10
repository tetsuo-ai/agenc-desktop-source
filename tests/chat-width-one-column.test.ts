/**
 * The conversation has one width: assistant text, tables, code, the person's bubble, the scroll-down button and the
 * composer share the reading column's left and right edges at every window width, with the sidebar and a side panel
 * open or closed. Nothing is wider than the column; a table scrolls inside its own box (it never reaches past the
 * column on the right). The real Transcript and stylesheets in an offscreen window.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { LOOK_THEMES, measureInLook } from "./helpers/look-page.js";

const prose = readFileSync(new URL("../src/renderer/src/look/prose.css", import.meta.url), "utf8");
const tokens = readFileSync(new URL("../src/renderer/src/look/tokens.css", import.meta.url), "utf8");

describe("the shared chat width", () => {
  it("lets no table or answer reach past the reading column", () => {
    expect(prose).not.toContain("breakout");
    expect(tokens).not.toContain("breakout");
    expect(prose).not.toContain("md-table-room");
    expect(prose).toMatch(/\.md-table-wrap \{\s*width: 100%;\s*max-width: 100%;/);
    expect(prose).toMatch(/\.md-table-scroll \{[^}]*max-width: 100%;[^}]*overflow-x: auto;/);
  });

  it("gives every part of the chat the composer's left and right edges, at every width", async () => {
    const result = await measureInLook<Record<string, readonly [number, number] | boolean | null>>(String.raw`
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { flushSync } from 'react-dom';
      import { Transcript } from './src/renderer/src/components/Transcript.tsx';
      window.agenc = new Proxy({ platform: 'linux', timeline: true, delegationJobs: async () => [], resolveMessagePaths: async () => ({}), terminalAvailable: async () => false, terminalRunShells: async () => ({}), onEvent: () => () => {} },
        { get: (target, key) => key in target ? target[key] : () => Promise.resolve(null) });
      const cell = 'Reproduje que src/app.test.ts se detecta como src/app.test, y una explicacion bastante larga para forzar el ancho de la tabla.';
      const table = '| Tarea | Pago | Detalle |\n|---|---:|---|\n' + [1, 2, 3].map(i => '| ' + i + '. Corregir rutas | ' + i + ' USD | ' + cell + ' |').join('\n');
      const fence = String.fromCharCode(96).repeat(3);
      const url = 'https://example.com/' + 'a-very-long-path-segment/'.repeat(8) + 'end';
      const items = [
        { kind: 'user', id: 'u1', delivery: 'committed', text: 'Una pregunta larga ' + 'que sigue '.repeat(30) + url },
        { kind: 'assistant', id: 'a1', turnId: 't1', text: 'Texto.\n\n' + table + '\n\n' + url + '\n\n' + fence + 'ts\nconst line = call(' + 'argumentNumberOne, '.repeat(12) + ');\n' + fence + '\n\n' + 'x'.repeat(200) },
        { kind: 'turn-result', id: 'r1', ok: true, text: '', turnId: 't1', stopReason: 'completed', durationMs: 1000 },
      ];
      flushSync(() => createRoot(document.getElementById('root')).render(
        <div className="app"><main className="main"><div className="main-column"><div className="work-row"><div className="panel" style={{ height: '100vh' }}>
          <Transcript items={items} streaming={false} timeline={true} sessionKey="w" cwd="/w" turnStartedAt={0} />
          <div className="composer" data-chat-composer=""><div className="composer-inner"><textarea rows="2" defaultValue="x" /></div></div>
        </div></div></div></main></div>));
      const edges = node => { const box = node.getBoundingClientRect(); return [Math.round(box.left * 10) / 10, Math.round(box.right * 10) / 10]; };
      window.measure = async () => {
        const scroller = document.querySelector('.transcript');
        scroller.scrollTop = scroller.scrollHeight;
        await new Promise(done => setTimeout(done, 200));
        scroller.scrollTop = 0;
        await new Promise(done => setTimeout(done, 500));
        const pick = selector => { const node = document.querySelector(selector); return node ? edges(node) : null; };
        const column = edges(document.querySelector('.transcript-inner'));
        const past = [...document.querySelectorAll('.transcript-inner .md *, .transcript-inner .msg-user *')]
          .filter(node => !node.closest('.md-table-scroll, pre') && node.getBoundingClientRect().right > column[1] + 0.6).length;
        return { composer: pick('[data-chat-composer]'), column: pick('.transcript-inner'), bubble: pick('.msg-user'), answer: pick('.msg-assistant'),
          table: pick('.md-table-wrap'), tableBox: pick('.md-table-scroll'), code: pick('.code-block'), jump: pick('.jump-bottom'),
          past, sideways: scroller.scrollWidth > scroller.clientWidth + 1 || document.documentElement.scrollWidth > innerWidth + 1 };
      };
    `, { dark: LOOK_THEMES.dark }, { widths: [420, 900, 1280, 1920, 2560] });
    for (const [name, m] of Object.entries(result)) {
      const composer = m.composer as readonly [number, number];
      expect(m.column, name).toEqual(composer);
      expect(m.answer, name).toEqual(composer);
      expect(m.table, name).toEqual(composer);
      expect(m.code, name).toEqual(composer);
      expect((m.bubble as readonly [number, number])[1], name).toBe(composer[1]);
      expect((m.tableBox as readonly [number, number])[1], name).toBeLessThanOrEqual(composer[1]);
      const jump = m.jump as readonly [number, number];
      expect((jump[0] + jump[1]) / 2, name).toBeCloseTo((composer[0] + composer[1]) / 2, 0);
      expect(m.past, name).toBe(0);
      expect(m.sideways, name).toBe(false);
    }
  }, 120_000);
});
