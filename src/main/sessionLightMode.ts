/**
 * Core rejects runtime options it does not know, so an older daemon never sees
 * `lightMode`, not even `false`: Light arrived in Core protocol 1.19.
 */
const LIGHT_MODE_PROTOCOL_MINOR = 19;

export function lightModeRuntimeOptions(
  lightMode: unknown,
  serverProtocolVersion: string | undefined,
): { readonly lightMode?: boolean } {
  if (lightMode !== undefined && typeof lightMode !== "boolean") {
    throw new Error("Invalid Light mode setting.");
  }
  const version = /^(\d+)\.(\d+)\.(\d+)$/.exec(serverProtocolVersion ?? "");
  const supported = version !== null
    && (Number(version[1]) > 1 || (Number(version[1]) === 1 && Number(version[2]) >= LIGHT_MODE_PROTOCOL_MINOR));
  if (lightMode === true && !supported) {
    throw new Error("Light mode requires Core protocol 1.19 or newer. Update the runtime to continue a Light session, or turn off Light mode in Settings > General before creating a new session.");
  }
  return supported ? { lightMode: lightMode === true } : {};
}

/**
 * A new conversation using the settings default has no mode to preserve yet.
 * Light is the default, so a Core too old for it starts a standard session.
 * Continuations and forks use the strict check above.
 */
export function newSessionLightModeOptions(
  lightMode: unknown,
  serverProtocolVersion: string | undefined,
): { readonly lightMode?: boolean } {
  try {
    return lightModeRuntimeOptions(lightMode, serverProtocolVersion);
  } catch (error) {
    if (lightMode === true) return lightModeRuntimeOptions(false, serverProtocolVersion);
    throw error;
  }
}
