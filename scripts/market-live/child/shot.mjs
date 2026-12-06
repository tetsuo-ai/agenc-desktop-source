// node shot.mjs <ws url> <png>: one screenshot of the renderer (fixture diagnostics).
import { writeFileSync } from "node:fs";
const [url, out] = process.argv.slice(2);
const socket = new WebSocket(url);
await new Promise((ok, fail) => { socket.onopen = ok; socket.onerror = fail; });
socket.send(JSON.stringify({ id: 1, method: "Page.captureScreenshot", params: { format: "png" } }));
const reply = await new Promise((ok) => { socket.onmessage = ({ data }) => ok(JSON.parse(data)); });
writeFileSync(out, Buffer.from(reply.result.data, "base64"));
process.exit(0);
