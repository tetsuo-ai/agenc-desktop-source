// A small Chrome DevTools Protocol client over Node's own WebSocket.
export async function connect(port, { timeoutMs = 60000 } = {}) {
  const start = Date.now();
  let page;
  while (!page) {
    try {
      const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
      page = targets.find(t => t.type === "page" && !t.url.startsWith("devtools"));
    } catch {}
    if (!page) { if (Date.now() - start > timeoutMs) throw new Error("no page target"); await new Promise(r => setTimeout(r, 300)); }
  }
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 0; const pending = new Map();
  ws.onmessage = ev => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
  const send = (method, params = {}) => new Promise((res, rej) => { id += 1; pending.set(id, m => m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result)); ws.send(JSON.stringify({ id, method, params })); });
  const evaluate = async (expression) => {
    const r = await send("Runtime.evaluate", { expression: `(async () => { ${expression} })()`, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  const waitFor = async (expression, label, ms = 60000) => {
    const t0 = Date.now();
    for (;;) {
      const v = await evaluate(expression).catch(() => null);
      if (v) return v;
      if (Date.now() - t0 > ms) throw new Error(`timeout waiting for ${label}`);
      await new Promise(r => setTimeout(r, 400));
    }
  };
  return { send, evaluate, waitFor, close: () => ws.close() };
}
