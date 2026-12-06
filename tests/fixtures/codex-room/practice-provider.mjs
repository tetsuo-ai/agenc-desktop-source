import assert from "node:assert/strict";

export function practiceResponse(path, body, answer, plan = false) {
  assert.equal(body.model, "gpt-5.4-mini-2026-03-17");
  if (path === "/v1/responses/input_tokens")
    return { type: "application/json", data: JSON.stringify({ input_tokens: 1200 }) };
  assert.equal(path, "/v1/responses");
  assert.equal(body.store, false);
  assert.equal(body.stream, true);
  if (plan) assert.equal(body.max_output_tokens,undefined);
  else assert.ok(body.max_output_tokens > 0 && body.max_output_tokens <= 8192);
  const done = body.input.some((item) => item.type === "function_call_output");
  const output = done
    ? [{ type: "message", role: "assistant", content: [{ type: "output_text", text: answer }] }]
    : [
        {
          type: "function_call",
          name: "room_shell",
          ...(plan && {namespace:"room"}),
          call_id: "call_welcome",
          arguments: JSON.stringify({
            command:
              "mkdir -p /work/outbox && printf '%s' 'Welcome to the neighbourhood, new friend!' > /work/outbox/answer.txt",
          }),
        },
      ];
  const response = {
    id: "resp_practice",
    model: body.model,
    status: "completed",
    output,
    usage: {
      input_tokens: 1200,
      input_tokens_details: { cached_tokens: 0 },
      output_tokens: 25,
      total_tokens: 1225,
    },
  };
  return {
    type: "text/event-stream",
    data:
      "event: response.completed\ndata: " + JSON.stringify({ type: "response.completed", response }) + "\n\n",
  };
}
