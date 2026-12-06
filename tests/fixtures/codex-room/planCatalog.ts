/**
 * The ChatGPT plan's Codex model catalog as the Linux PC's own Codex CLI cached it on 2026-12-02 at 22:42Z (the
 * 0.1.22 real-money test, bug J): each model's slug and visibility, nothing else. No login, token or account in it.
 */
export const PC_PLAN_CATALOG_2026_12_02: readonly (readonly [string, "list" | "hide"])[] = [
  ["gpt-6.2-sol", "list"], ["gpt-6.2-astra", "list"], ["gpt-6.1-terra", "list"], ["gpt-6.1-sol", "list"],
  ["gpt-6-astra", "list"], ["gpt-6-sol", "list"], ["gpt-6-luna", "list"], ["gpt-5.6-luna", "list"],
  ["gpt-reserve", "hide"], ["gpt-5.6-sol", "hide"], ["gpt-5.6-terra", "hide"], ["codex-auto-review", "hide"],
];

/**
 * A catalog as the plan's route answers, in its shape and about its size: every model carries its instructions
 * (`model_messages`), about 50 KB each in the public Codex copy of the catalog (codex-rs/models-manager/models.json,
 * 668 KB for 14 models). Made up here: only the slugs and visibility above come from the PC.
 */
export function planCatalog(models = PC_PLAN_CATALOG_2026_12_02, instructionsBytes = 50_000) {
  return {
    models: models.map(([slug, visibility], priority) => ({
      slug, display_name: slug.toUpperCase(), visibility, supported_in_api: true, priority,
      minimal_client_version: "0.144.0", context_window: 272_000,
      model_messages: { instructions_template: "You are Codex. ".repeat(Math.ceil(instructionsBytes / 15)) },
    })),
  };
}
