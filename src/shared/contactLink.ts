export type ContactParts = { name: string; code: string };
const web = "https://agenc.ag/chat#";
export const contactLink = ({ name, code }: ContactParts) => web + name + ":" + code;
export const contactAddress = ({ name, code }: ContactParts) => "agenc:" + name + ":" + code;

export function isReservedName(input: string): boolean {
  const key = input.trim().toLowerCase().replace(/[-_]/g, "");
  return !key || /agenc|support/.test(key) || /^(help|admin|team|official|wallet|market|tetsuo|signerless)$/.test(key);
}

const codePattern = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
export const validCode = (code: unknown): code is string => typeof code === "string" && codePattern.test(code);

// Never let URL normalization repair a wrong host, path, separator or fragment.
export function parseContactLink(text: unknown): ContactParts | undefined {
  if (typeof text !== "string" || text.length > 100) return;
  const body = text.startsWith(web) ? text.slice(web.length).replace("%3A", ":")
    : text.startsWith("agenc:") ? text.slice(6) : "";
  const parts = /^([A-Za-z_][A-Za-z0-9_-]{2,31}):(.{43})$/.exec(body);
  if (parts && !isReservedName(parts[1]!) && validCode(parts[2])) return { name: parts[1]!, code: parts[2] };
}
