// Evaluate one expression in a Desktop renderer over its debugging port.
//   node cdp.mjs <ws url> <expression>   (prints the JSON value)
const [url, expression] = process.argv.slice(2);
const socket = new WebSocket(url);
await new Promise((ok, fail) => { socket.onopen = ok; socket.onerror = fail; });
socket.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } }));
const reply = await new Promise((ok) => { socket.onmessage = ({ data }) => ok(JSON.parse(data)); });
socket.close();
if (reply.result?.exceptionDetails) { console.error(JSON.stringify(reply.result.exceptionDetails)); process.exit(1); }
console.log(JSON.stringify(reply.result?.result?.value ?? reply, null, 1));
process.exit(0);
