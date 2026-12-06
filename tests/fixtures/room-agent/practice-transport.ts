// Local build for the practice test. Both model paths go only to this stand-in.
import { readFileSync } from "node:fs";

export const providerFetch: typeof fetch = (input, init) => {
  const u = new URL(String(input));
  if (
    u.origin !== "https://api.anthropic.com" ||
    !["/v1/messages", "/v1/messages/count_tokens"].includes(u.pathname)
  )
    throw new Error("Unexpected model request.");
  const port = Number(readFileSync(new URL("./practice-provider-port", import.meta.url), "utf8"));
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Missing practice provider port.");
  return fetch("http://127.0.0.1:" + port + u.pathname, init);
};
