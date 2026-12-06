/** A tool restricted to observing state cannot have dispatched a mutation. */
export async function desktopReadResult<T>(toolName: string, meta: Record<string, unknown> | undefined, read: () => T | Promise<T>) {
  try { return await read(); }
  catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const result = { content: [{ type: "text" as const, text: message }], isError: true };
    const toolUseId = meta?.["agenccode/toolUseId"];
    if (typeof toolUseId !== "string" || !toolUseId) return result;
    return { ...result, _meta: { "agenc.desktopControl.effect": { version: 1, toolUseId, toolName,
      disposition: "confirmed_no_effect", evidence: "This observation failed. The read-only tool did not dispatch navigation, input or an application state mutation." } } };
  }
}
