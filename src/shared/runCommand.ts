/** Characters that can make executed text differ from the displayed block. */
export function unsafeRunText(value: string): boolean {
  return /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\p{Bidi_Control}\p{Default_Ignorable_Code_Point}]/u.test(value);
}

export function runTabTitle(command: string): string {
  const firstLine = command.split(/\r?\n/u).find(line => line.trim())?.trim().replace(/\s+/gu, " ") ?? "Command";
  const title = `Run: ${firstLine}`;
  return title.length > 48 ? `${title.slice(0, 47)}…` : title;
}

export function compactRunOutput(value: string): string {
  const plain = value.replace(/\u001b\][\s\S]*?(?:\u0007|\u001b\\)/g, "")
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/\u001b\][^\u0007]*$/g, "")
    .replace(/\u001b\[[0-?]*[ -/]*$/g, "")
    .replace(/\u001b[@-Z\\-_]/g, "").replace(/\r\n?/g, "\n");
  return plain.split("\n").slice(-200).join("\n").slice(-16_384);
}

export function runOutputLabel(running: boolean, exitCode?: number): string {
  return running ? "Running" : exitCode !== undefined && exitCode !== 0 ? `Exit code ${exitCode}` : "Output";
}

export function runOutputText(text: string, running: boolean, error?: string): string {
  return error ?? (text || (running ? "" : "(no output)"));
}

export function runWaitingForInput(text: string, running: boolean, startedAt: number, now: number): boolean {
  if (!running) return false;
  if (!text && now - startedAt >= 2000) return true;
  return /(?:^|\n)[^\n]*[:?] $/u.test(text);
}
