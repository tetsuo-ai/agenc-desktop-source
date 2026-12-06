export async function boundedText(response: Response, bytes: number): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error();
  const parts: Buffer[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > bytes) throw new Error();
      parts.push(Buffer.from(value));
    }
    return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(parts));
  } finally {
    await reader.cancel().catch(() => {});
  }
}
