interface SessionModelHint {
  readonly model?: string;
  readonly provider?: string;
}

export interface ActiveSessionModel {
  readonly model: string | null;
  readonly provider: string;
}

function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed.length === 0 ? undefined : trimmed;
}

function concreteModel(value: string | undefined): string | undefined {
  const model = nonEmpty(value);
  return model === "default" || model === "daemon" ? undefined : model;
}

/**
 * Accepted local switches outrank creation/list metadata, but a default
 * placeholder is not a model identity. Read the session directly so the
 * first render does not depend on the metadata-seeding passive effect.
 */
export function resolveActiveSessionModel(input: {
  readonly stored?: SessionModelHint;
  readonly created?: SessionModelHint;
  readonly session?: SessionModelHint | null;
  readonly reported?: SessionModelHint | null;
  readonly defaults: { readonly model: string; readonly provider: string };
}): ActiveSessionModel {
  const candidates = [input.stored, input.created, input.session].map(hint =>
    hint?.provider === "daemon" ? { model: hint.model } : hint);
  const defaultProvider = nonEmpty(input.defaults.provider) ?? "";
  for (const [index, candidate] of candidates.entries()) {
    const model = concreteModel(candidate?.model);
    if (model === undefined) continue;
    // Keep a complete pair together. Older metadata may contain only a
    // model, in which case another session-specific source supplies its
    // provider before the defaults for future sessions are considered.
    const provider = nonEmpty(candidate?.provider)
      ?? [...candidates.slice(index + 1), ...candidates.slice(0, index)]
        .map((fallback) => nonEmpty(fallback?.provider))
        .find((value) => value !== undefined)
      ?? defaultProvider;
    return { model, provider };
  }
  const reportedModel = concreteModel(input.reported?.model);
  const reportedProvider = nonEmpty(input.reported?.provider);
  if (reportedModel !== undefined && reportedProvider !== undefined && reportedProvider !== "daemon") {
    return { model: reportedModel, provider: reportedProvider };
  }
  const provider = candidates.map((candidate) => nonEmpty(candidate?.provider))
    .find((value) => value !== undefined) ?? defaultProvider;
  return {
    provider,
    // A provider-only session must not inherit another provider's model.
    model: provider === defaultProvider
      ? concreteModel(input.defaults.model) ?? null
      : null,
  };
}
