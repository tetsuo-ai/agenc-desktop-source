import { parentPort } from "node:worker_threads";

// electron-vite emits this entry as CommonJS. A dynamic import keeps parse5's
// ESM package loadable by Electron's Node runtime.
const parser = import("parse5");

const isElement = node => "tagName" in node;

function documentParts(html, parse) {
  const max = html.length;
  let length = Math.min(max, 8192);
  while (true) {
    const document = parse(html.slice(0, length), { sourceCodeLocationInfo: true });
    const root = document.childNodes.find(node => isElement(node) && node.tagName === "html");
    const head = root?.childNodes.find(node => isElement(node) && node.tagName === "head");
    const body = root?.childNodes.find(node => isElement(node) && node.tagName === "body");
    if (length === max || head?.sourceCodeLocation?.endTag) return { root, head, body };
    length = body?.sourceCodeLocation?.startTag || body?.childNodes.length ? max : Math.min(max, length * 2);
  }
}

function extract(html, parse) {
  const { root, head, body } = documentParts(html, parse);
  const headClose = head?.sourceCodeLocation?.endTag?.startOffset;
  const htmlClose = root?.sourceCodeLocation?.endTag?.startOffset ?? html.length;
  const bodyClose = body?.sourceCodeLocation?.endTag?.startOffset ?? html.length;
  const meta = Object.create(null);
  let titleText = "";
  let faviconHref;
  let tags = 0;
  let titleSeen = false;
  const pending = [...(headClose === undefined ? body?.childNodes ?? [] : [])].reverse();
  pending.push(...[...(head?.childNodes ?? [])].reverse());
  while (pending.length) {
    const node = pending.pop();
    if (!isElement(node)) continue;
    const offset = node.sourceCodeLocation?.startOffset ?? Infinity;
    if (offset >= htmlClose || offset >= bodyClose || headClose !== undefined && offset >= headClose) continue;
    if (headClose === undefined && node.childNodes.length) pending.push(...[...node.childNodes].reverse());
    if (node.tagName !== "meta" && node.tagName !== "link" && node.tagName !== "title") continue;
    tags++;
    const attributes = Object.fromEntries(node.attrs.map(attribute => [attribute.name, attribute.value]));
    if (node.tagName === "meta") {
      const key = (attributes.property || attributes.name || "").toLowerCase();
      if (key && attributes.content && !meta[key]) meta[key] = attributes.content;
    } else if (node.tagName === "link" && !faviconHref) {
      if (/(^|\s)(?:shortcut\s+icon|icon|apple-touch-icon)(\s|$)/i.test(attributes.rel || "")) faviconHref = attributes.href;
    } else if (node.tagName === "title" && !titleSeen) {
      titleSeen = true;
      titleText = node.childNodes.map(child => "value" in child ? child.value : "").join("");
    }
    if (tags >= 400) break;
  }
  return { meta, titleText, faviconHref };
}

parentPort.on("message", async ({ id, kind, html }) => {
  try {
    const { parse } = await parser;
    const value = kind === "headClosed"
      ? !!documentParts(html, parse).head?.sourceCodeLocation?.endTag
      : extract(html, parse);
    parentPort.postMessage({ id, value });
  } catch {
    parentPort.postMessage({ id, error: true });
  }
});
