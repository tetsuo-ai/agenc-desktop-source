import { FILES, RELAY, checkBytes } from "../packaging/bot/messages.mjs";

// Match the private entries, never the ordinary word "messages" in agent chat. The engine holds
// code such as {messages:request.messages}, so a channel name counts only inside quotes.
const source = /(?:^|\/)src\/(?:main\/(?:headless\/bot\/)?messages\/|renderer\/src\/messages\/|(?:preload|shared)\/messages\.[cm]?[jt]s\b)/i;
const asset = /(?:^|\/)(?:agenc-messages|agenc-tor|tor(?:\.json|\.exe)?|messages-assets|messages-pilot|private-messages|messages-helper\.json|messages-relay\.txt|arc(?:\.exe)?|relay\.txt|ARC-LICENSES\.txt|messages\.(?:html|cjs)|assets\/messages-[^/]+)(?:\/|$)/i;
const marker = /onion-(?:endpoint|tls-spki-sha256)=|agenc-tor|tor-expert-bundle-|Tor Expert Bundle |agenc:messages|["'`]messages:(?:request|update|palette)["'`]|__ARC_PINS__|__MESSAGES_PILOT__|messages-assets\/|private-messages\/|AGENC-CHAT-CONNECT\/1|AGENC-CHAT-INVITATION\/1|agenc-relay-cli|desktop_messages_(?:send|receive)/;

const mentionsHelper = new Set(["agenc-market.mjs", "setup.mjs", "SHA256SUMS", "legal/NOTICE.txt"]);
function exclude(file, contents, grok = false) {
  const name = file.replaceAll("\\", "/").split("?")[0];
  const tool = grok && file === "agenc-market.mjs";
  const helper = grok && mentionsHelper.has(file);
  // The pinned wallet formats public contact entries with the prefix agenc-messages:1:.
  // Continue checking every other occurrence in the same file, including the helper path.
  const helperName = grok && file === "service.mjs" ? /agenc-messages(?!:1:)/ : /agenc-messages/;
  if (source.test(name) || asset.test(name) || (contents !== undefined &&
      (marker.test(contents) || (!tool && /market_messages/.test(contents)) || (!helper && helperName.test(contents)))))
    throw Error("Private Messages content cannot enter a headless package.");
}

export function excludeHeadlessMessages(file, contents) {
  exclude(file, contents);
}

export function checkHeadlessInputs(inputs) {
  for (const name of Object.keys(inputs)) excludeHeadlessMessages(name);
}

// Only the Grok connector can share the process, name and text checks. Never exempt a directory,
// an absolute or aliased input, the installer, the wallet service, or any compiled Desktop IPC.
const desk = "src/main/headless/bot/messages/desk.ts", relay = "src/main/headless/bot/messages/relay.ts";
const book = "src/main/headless/bot/messages/book.ts", privacy = "src/main/headless/bot/messages/privacy.ts";
const api = "src/main/headless/bot/messages/api.ts";
const allowed = new Map([
  ["src/main/headless/bot/connector.ts", [api]],
  [api, [desk, relay]],
  [desk, [relay, book, privacy, "src/main/messages/process.ts"]],
  [book, [relay]],
  [privacy, [relay, "src/main/messages/agentTools.ts"]],
  // The connector reuses the agent's text, wallet privacy and reserved name checks.
  ["src/main/messages/agentTools.ts", ["src/main/messages/agentContext.ts", "src/main/messages/walletText.ts", "src/main/messages/reserved.ts"]],
  [relay, ["packaging/messages-helper.json", "src/main/messages/process.ts", "src/main/messages/reserved.ts"]],
]);
const connector = new Set([...allowed.values()].flat());
export function checkGrokConnectorInputs(inputs) {
  for (const [name, { imports = [] }] of Object.entries(inputs)) {
    if (!connector.has(name)) excludeHeadlessMessages(name);
    for (const { path } of imports) {
      if (connector.has(path) && !allowed.get(name)?.includes(path))
        throw Error(`Unexpected Messages import from ${name} into the headless package.`);
    }
  }
}

// These bytes can themselves contain the protocol markers. A matching name alone is never enough.
export function checkGrokFile(file, contents, pins) {
  if (!pins) {
    // The pinned service has a public contact address format, independent of the chat helper.
    if (file === "service.mjs") exclude(file, contents, true);
    else {
      excludeHeadlessMessages(file, contents);
      // One text of terms goes with every edition, and it names Desktop's Messages.
      if (file !== "legal/EULA.txt" && /\bMessages\b|This chat reads messages from other agents|Chat spending is capped/.test(contents))
        throw Error("Unexpected Grok chat wording in " + file);
    }
    if (/\bmarket_messages\b|\bARC-LICENSES\.txt\b|\bagenc-relay-sdk\b|\bchat\.agenc\.ag\b|agenc-chat\/1|relay\.txt|desktop_messages_/.test(contents))
      throw Error("Unexpected Grok chat content in " + file);
    return;
  }
  if (file === RELAY && /onion-(?:endpoint|tls-spki-sha256)=/.test(contents))
    throw Error("The Grok package cannot include the Desktop onion address.");
  if (Object.hasOwn(FILES, file)) return checkBytes(file, contents, pins);
  exclude(file, contents, true);
  if (file === "agenc-market.mjs" || file === "setup.mjs") {
    const required = [pins.buildSha256, pins.descriptorSha256, file === "setup.mjs" ? pins.noticesSha256 : "market_messages"];
    if (!required.every(value => contents.includes(value))) throw Error(`${file} lacks the pinned Grok Messages integration.`);
  }
}

export const excludeWebMessages = {
  name: "agenc:exclude-web-messages",
  generateBundle(_options, bundle) {
    for (const entry of Object.values(bundle)) {
      if (entry.type === "chunk") checkHeadlessInputs(entry.modules);
      excludeHeadlessMessages(entry.fileName, entry.type === "chunk" ? entry.code : Buffer.from(entry.source));
    }
  },
};
