// Gemini 3.8 Flash publishes independent input and output limits for both endpoints.
// Token counting is an estimate. Only these provider-enforced ceilings bound a paid request.
export const googleLimits = { input: 1_048_576, output: 65_536 } as const;

// One paid call may hold at most this many tokens in the app, the wallet and the worker.
export const CALL_TOKEN_CEILING = 1_000_000;
// The host proxy refuses an Antigravity request body above this many bytes. Only text and
// tool parts are accepted and a text token is at least one byte, so the bytes bound the input
// tokens. The cap is lowered if the model's output would not fit under the ceiling with it.
export const googleInputCap = Math.min(900_000, CALL_TOKEN_CEILING - googleLimits.output);
// Worst case of one Antigravity call: the input cap plus the model's maximum output.
export const googleCallTokens = googleInputCap + googleLimits.output;
