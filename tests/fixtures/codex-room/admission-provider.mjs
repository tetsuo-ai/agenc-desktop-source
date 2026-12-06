// The readiness program can count a fixed fixture string. No network is opened.
import {writeFileSync} from "node:fs";
import {join} from "node:path";
export const admissionFetch = (options) => async (url, request) => {
  request.signal.throwIfAborted();
  writeFileSync(join(options.folder,"probe-started"),"");
  if (options.slow) {
    await new Promise((_,reject) => request.signal.addEventListener("abort",()=>reject(new Error("Probe stopped.")),{once:true}));
  }
  if (String(url) === "https://api.anthropic.com/v1/messages/count_tokens" && request.method === "POST" && request.redirect === "error") {
    const allowed = request.headers.authorization === "Bearer fake-only-practice-login";
    return Response.json(allowed ? {input_tokens: 4} : {}, {status: allowed ? 200 : 401});
  }
  // The plan's own catalog on its official route, asked as the room's pinned Codex: the slugs and visibility the owner's
  // Linux PC listed on 2026-12-02. Only the stand-in plan access token reads it.
  if (String(url) === "https://chatgpt.com/backend-api/codex/models?client_version=0.173.0" && request.method === "GET" &&
      request.redirect === "error" && request.headers["chatgpt-account-id"] === "acct-admission") {
    const allowed = request.headers.authorization === "Bearer " + options.access;
    const models = [["gpt-6.2-sol","list"],["gpt-6-luna","list"],["gpt-5.6-luna","list"],["codex-auto-review","hide"]];
    return Response.json(allowed ? {models:models.map(([slug,visibility])=>({slug,visibility}))} : {}, {status:allowed ? 200 : 401});
  }
  // The check's one test request to the plan's model (0.1.23): a Lite request with the stand-in access only.
  if (String(url) === "https://chatgpt.com/backend-api/codex/responses" && request.method === "POST" && request.redirect === "error") {
    const allowed = request.headers.authorization === "Bearer " + options.access &&
      request.headers["x-openai-internal-codex-responses-lite"] === "true" && request.headers["x-codex-routing-hint"] === "model=gpt-6-luna";
    if (!allowed) return new Response(null, {status:401});
    // A route that refuses the room's request, with words that must never reach a log or Settings.
    if (options.refuse)
      return Response.json({error:{type:"invalid_request_error", param:"tools", message:"Unsupported tools " + options.access}}, {status:400});
    const {model} = JSON.parse(request.body);
    const item = {type:"message", id:"msg_check", role:"assistant", status:"completed", content:[{type:"output_text", text:"ready"}]};
    const events = [{type:"response.output_item.done", output_index:0, item},
      {type:"response.completed", response:{status:"completed", output:[], model, usage:{input_tokens:300, output_tokens:2, total_tokens:302}}}];
    // With no content type, as the plan's Lite route answered it on mainnet (0.1.23): the room reads it as Codex does.
    return new Response(new Blob([events.map(e => "data: " + JSON.stringify(e) + "\n\n").join("")]).stream(), {headers:{"openai-model":model}});
  }
  const {model,input} = JSON.parse(request.body);
  if (String(url) !== "https://api.openai.com/v1/responses/input_tokens" ||
      request.method !== "POST" || request.redirect !== "error" || !model || input !== "Ready.")
    throw new Error("Unexpected readiness request.");
  if (request.headers.authorization === "Bearer fake-probe-token") return new Response("fake-probe-token");
  const ok = request.headers.authorization === "Bearer test-api-key-for-admission";
  return Response.json(ok ? {input_tokens:2} : {}, {status:ok ? 200 : 401});
};
