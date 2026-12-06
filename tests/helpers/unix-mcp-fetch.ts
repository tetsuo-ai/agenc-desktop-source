import { request as httpRequest } from "node:http";
import { Readable } from "node:stream";

/** Exercise the real private listener, never a test-only TCP fallback. */
export function createUnixMcpFetch(socketPath: string): typeof fetch {
  return async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const body = request.body ? Buffer.from(await request.arrayBuffer()) : undefined;
    return new Promise<Response>((resolve, reject) => {
      const outgoing = httpRequest({
        socketPath, method: request.method, path: url.pathname + url.search,
        headers: { ...Object.fromEntries(request.headers), host: url.host },
        signal: request.signal,
      }, incoming => {
        const headers = new Headers();
        for (let index = 0; index < incoming.rawHeaders.length; index += 2) {
          headers.append(incoming.rawHeaders[index]!, incoming.rawHeaders[index + 1]!);
        }
        const status = incoming.statusCode ?? 500;
        const empty = request.method === "HEAD" || [204, 205, 304].includes(status);
        if (empty) incoming.resume();
        resolve(new Response(empty ? null : Readable.toWeb(incoming) as ReadableStream<Uint8Array>, { status, headers }));
      });
      outgoing.on("error", reject);
      outgoing.end(body);
    });
  };
}
