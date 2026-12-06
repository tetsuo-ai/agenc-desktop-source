import { ANTIGRAVITY_NEEDS_KEY } from "../../src/main/outsideAgents/antigravityKey.js";

/** Every reason the Agent list can show (privateHermes.ts readiness, antigravityKey.ts, launcher.ts), with variable parts filled in. */
export const REASONS = [
  "Hermes has DeepSeek switched off in config.yaml.",
  "Hermes has Kimi / Kimi Coding Plan switched off in config.yaml.",
  "Hermes sends its DeepSeek key to another address set in config.yaml.",
  "Desktop cannot read the provider settings in Hermes's config.yaml.",
  "Choose a provider with hermes model.",
  "Hermes Agent has no DeepSeek key Desktop can use. Set it up in Hermes, or add a DeepSeek key in Settings > Providers.",
  "Hermes Agent has no Kimi (Moonshot) key Desktop can use. Set it up in Hermes.",
  ANTIGRAVITY_NEEDS_KEY,
  "Hermes Agent cannot start in this Desktop.",
  "Hermes Agent runs in Desktop on macOS for now. Use it in your own terminal.",
  "Desktop runs Hermes Agent from its installer's folder (~/.hermes). Reinstall Hermes Agent with its installer.",
  "Choose Hermes Agent's model first: run hermes model in your terminal.",
  "Hermes Agent uses Kimi (Moonshot) here, which Desktop has no key for. Choose another provider with hermes model in your terminal.",
  "Hermes Agent signs in to Nous Portal with an account here, and Desktop gives it a key only. Choose another provider with hermes model in your terminal.",
  "Add a Kimi (Moonshot) key in Settings > Providers.",
  "Add a DeepSeek key in Settings > Providers.",
  "Hermes Agent uses Fireworks here: add FIREWORKS_API_KEY to Desktop's environment.",
  "Hermes Agent uses Fireworks here, and Desktop sends FIREWORKS_API_KEY to Fireworks only. Choose another provider with hermes model in your terminal.",
  "Hermes Agent reads a Kimi (Moonshot) key from KIMI_API_KEY or MOONSHOT_API_KEY, and Desktop's is MOONSHOT_API_KEY. Add a Kimi (Moonshot) key in Settings > Providers.",
  "A reason nobody wrote a short form for: it goes on and on about things that do not fit in one line of the agent list at all.",
];

