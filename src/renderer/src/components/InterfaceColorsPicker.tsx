import { useId, type CSSProperties, type ReactNode } from "react";
import { INTERFACE_COLORS, type InterfaceColorsId } from "../interfaceColors.js";
import { settingAttrs, settingRows } from "../settingsSearch.js";
import "./interface-colors-picker.css";

/** Settings > Appearance, for the settings search (settingsSearch.ts). */
export const INTERFACE_COLOR_ROWS = settingRows("appearance", {
  interfaceColors: { name: "Sidebar and chat colors", desc: "Choose a color combination. Applies instantly and adapts to light or dark mode.", also: ["accent", "colour"] },
});

export function InterfaceColorsPicker({ value, onChange }: {
  readonly value: InterfaceColorsId;
  readonly onChange: (value: InterfaceColorsId) => void;
}): ReactNode {
  const descriptionId = useId();
  const row = INTERFACE_COLOR_ROWS.interfaceColors;
  return <fieldset className="interface-colors-picker" aria-describedby={descriptionId} {...settingAttrs(row)}>
    <legend className="settings-group-label">{row.name}</legend>
    <p id={descriptionId} className="setting-desc">{row.desc}</p>
    <div className="interface-colors-options">
      {INTERFACE_COLORS.map(preset => <label key={preset.id} className="interface-colors-option">
        <input type="radio" name={descriptionId} value={preset.id} checked={value === preset.id}
          onChange={() => onChange(preset.id)} aria-label={preset.label} />
        <span className="interface-colors-tile">
          <span className="interface-colors-preview" aria-hidden="true" style={{
            "--preview-sidebar-light": preset.light.sidebar, "--preview-chat-light": preset.light.chat,
            "--preview-text-light": preset.light.text, "--preview-accent-light": preset.light.accent,
            "--preview-sidebar-dark": preset.dark.sidebar, "--preview-chat-dark": preset.dark.chat,
            "--preview-text-dark": preset.dark.text, "--preview-accent-dark": preset.dark.accent,
          } as CSSProperties}>
            <span className="interface-colors-preview-sidebar"><i /><i /><i /></span>
            <span className="interface-colors-preview-chat"><i /><i /><span className="interface-colors-preview-composer"><i /></span></span>
          </span>
          <span className="interface-colors-caption"><span>{preset.label}</span><span className="interface-colors-check" aria-hidden="true">✓</span></span>
          <span className="interface-colors-description">{preset.description}</span>
        </span>
      </label>)}
    </div>
  </fieldset>;
}
