import { personName, type Contact } from "../shared/messages.js";

function draft(subject: string, about: string, end = ""): string {
  const body = about + "\r\n\r\nWhat happened:\r\n" + end;
  return "mailto:legal@agenc.ag?subject=" + encodeURIComponent(subject) + "&body=" + encodeURIComponent(body);
}

export function contactReport(contact: Pick<Contact, "account" | "name">): string {
  const name = personName(contact).replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029]+/gu, " ");
  return draft("Report a Messages account", `Account ID: ${contact.account}\r\nName: ${name}`,
    "\r\n\r\nAdd a copy of the messages you want us to see. We cannot read your chat.");
}

export function marketReport(kind: unknown, address: unknown): string | undefined {
  if (typeof address !== "string" || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/u.test(address)) return;
  if (kind === "service") return draft("Report a service", "https://agenc.ag/listings/" + address);
  if (kind === "job") return draft("Report a job", "https://agenc.ag/tasks/" + address);
}
