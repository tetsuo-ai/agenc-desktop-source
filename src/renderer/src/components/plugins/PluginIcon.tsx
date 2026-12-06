import { useEffect, useState, type CSSProperties, type ReactNode } from "react";

import { icons } from "../../icons.js";
import { AgencLogo } from "../AgencLogo.js";
import type { PluginIconKind } from "./pluginUiTypes.js";

const assetIcons: Partial<Record<PluginIconKind, string>> = {
  zeroday: icons.cardZeroday,
  iot: icons.cardIot,
  ledger: icons.cardLedger,
  llm: icons.cardLlmChecker,
  github: icons.pluginGithub,
  figma: icons.pluginFigma,
  linear: icons.pluginLinear,
  notion: icons.pluginNotion,
  slack: icons.pluginSlack,
  browser: icons.cardResearch,
  code: icons.cardCode,
  docs: icons.cardArticle,
  image: icons.cardImage,
};

const brandIcons = new Set<PluginIconKind>([
  "github",
  "figma",
  "linear",
  "notion",
  "slack",
]);

export function PluginIcon({
  kind,
  name,
  accent,
  logo,
  size = "medium",
}: {
  readonly kind: PluginIconKind;
  readonly name: string;
  readonly accent?: string;
  readonly logo?: string;
  readonly size?: "small" | "medium" | "large" | "hero";
}): ReactNode {
  const trustedLogo = logo?.startsWith("agenc-media://") === true ? logo : undefined;
  const [logoFailed, setLogoFailed] = useState(false);
  useEffect(() => setLogoFailed(false), [trustedLogo]);

  // Curated card art wins: it is drawn for this surface at this size.
  // A plugin's own manifest logo is the fallback, then the AgenC mark.
  const cardArt = assetIcons[kind];
  const customLogo =
    cardArt === undefined && trustedLogo !== undefined && !logoFailed;
  const asset = cardArt ?? (customLogo ? trustedLogo : undefined);
  const style = accent === undefined
    ? undefined
    : ({ "--plugin-accent": accent } as CSSProperties);
  // Real artwork (curated card art or a plugin's own logo) sits on the
  // contrast plate; vendor brand marks keep their own treatment.
  const originClass = brandIcons.has(kind)
    ? " plugin-icon-brand"
    : asset !== undefined
      ? " plugin-icon-custom"
      : " plugin-icon-illustrated";
  return (
    <span
      className={`plugin-icon plugin-icon-${size} plugin-icon-${kind}${originClass}`}
      style={style}
      title={name}
      data-plugin-icon={kind}
      aria-hidden="true"
    >
      {asset !== undefined ? (
        <img
          src={asset}
          alt=""
          onError={customLogo ? () => setLogoFailed(true) : undefined}
        />
      ) : (
        <AgencLogo className="plugin-icon-agenc-mark" />
      )}
    </span>
  );
}
