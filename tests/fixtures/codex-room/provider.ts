import { readFileSync } from "node:fs";

/**
 * A finished Responses stream. `model` is the model the answer names; `served` adds the provider's own header
 * naming the model it ran (`openai-model`, which the ChatGPT route sends).
 */
export function streamReply(output: object[], model = "gpt-5.4-mini-2026-03-17", served?: string) {
  const response = {
    id: "resp_test",
    status: "completed",
    output,
    model,
    usage: {
      input_tokens: 120,
      input_tokens_details: { cached_tokens: 20 },
      output_tokens: 12,
      total_tokens: 132,
    },
  };
  return new Response(
    "event: response.completed\ndata: " + JSON.stringify({ type: "response.completed", response }) + "\n\n",
    { headers: { "content-type": "text/event-stream", ...(served !== undefined && { "openai-model": served }) } },
  );
}

/**
 * A finished Responses Lite stream, as the plan's route may send it: each item in its own
 * `response.output_item.done` event, a terminal `response.completed` whose `output` is empty, then lines Codex never
 * reads. `served` is the route's `openai-model` header (null for none); `usage` the terminal response's.
 */
export function liteStreamReply(
  output: object[],
  model = "gpt-6-luna",
  served: string | null | undefined = model,
  usage: object = { input_tokens: 900, input_tokens_details: { cached_tokens: 0 }, output_tokens: 40, total_tokens: 940 },
) {
  const events: object[] = [
    { type: "response.created", response: { id: "resp_lite", status: "in_progress", output: [], model } },
    ...output.flatMap((item, output_index) => [
      { type: "response.output_item.added", output_index, item },
      { type: "response.output_item.done", output_index, item },
    ]),
    { type: "response.completed", response: { id: "resp_lite", status: "completed", output: [], model, usage } },
  ];
  const body = events.map((event) => "event: " + (event as { type: string }).type + "\ndata: " + JSON.stringify(event) + "\n\n").join("") +
    "data: not json\n\n" + 'data: {"type":"response.output_item.done","output_index":9,"item":{"type":"message"}}\n\n';
  return new Response(body, { headers: { "content-type": "text/event-stream", ...(served != null && { "openai-model": served }) } });
}

/** The Lite answers built from how the public Codex 0.173.0 reads one (`lite-answer-<name>.sse`, sources in each file). */
export type LiteAnswer = "message" | "call" | "bare";

/** A Lite answer fixture's text, for `model` in place of gpt-6-luna. */
export function liteAnswerText(name: LiteAnswer, model = "gpt-6-luna"): string {
  return readFileSync(new URL("./lite-answer-" + name + ".sse", import.meta.url), "utf8").replaceAll("gpt-6-luna", model);
}

/**
 * A Lite answer fixture as the plan's route may send it. `contentType` is the answer's content type, null for none
 * (0.1.23's mainnet test request came back without text/event-stream, and Codex reads any); `served` is the route's
 * `openai-model` header, none by default; `text` replaces the fixture's.
 */
export function liteWire(name: LiteAnswer, options: { model?: string; contentType?: string | null; served?: string; text?: string } = {}) {
  const { model = "gpt-6-luna", contentType = null, served, text = liteAnswerText(name, model) } = options;
  const headers = new Headers();
  if (contentType !== null) headers.set("content-type", contentType);
  if (served !== undefined) headers.set("openai-model", served);
  // A Response gives a string body a text/plain content type unless it has one: a stream does not.
  return new Response(new Blob([text]).stream(), { headers });
}

/** A stream of these events, each as `event: <type>` and its data, with no content type. */
export function eventsWire(events: object[], contentType: string | null = null) {
  return liteWire("bare", { contentType, text: events.map((event) =>
    "event: " + String((event as { type?: unknown }).type) + "\ndata: " + JSON.stringify(event) + "\n\n").join("") });
}

/**
 * A stand-in for the plan's route as the room's check meets it: the catalog on the models route, and a one-word Lite
 * answer (or `answer`'s) to the check's test request. Nothing leaves this computer.
 */
export function planRoute(catalog: unknown, answer = (model: string) => liteStreamReply(
  [{ type: "message", id: "msg_check", role: "assistant", status: "completed", content: [{ type: "output_text", text: "ready" }] }], model)) {
  return async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    if (String(url).startsWith("https://chatgpt.com/backend-api/codex/models")) return Response.json(catalog);
    return answer(JSON.parse(String(init?.body)).model);
  };
}
