import { useId, useState, type KeyboardEvent, type SyntheticEvent } from "react";
import { parseUsdc } from "../../../../vendor/agenc-wallet/format.js";
import { MarketSelect } from "./parts.js";

/** Only an untouched price follows a later overview. Keep the currency even if an edit is undone. */
export function useNewPrice(enabled: boolean | undefined, sol: string, initial?: { usdc: boolean; value?: string }) {
  const [entry, setEntry] = useState(initial);
  const usdc = entry?.usdc ?? (enabled === true);
  const value = entry?.value ?? (usdc ? "2.00" : sol);
  const keep = () => setEntry({ usdc, value });
  // The custom Select picks an option by click or key instead of a native change event.
  const pick = (event: SyntheticEvent) => {
    if ((event.target as Element).closest('[role="option"]')) keep();
  };
  return {
    usdc, value, edited: !!entry,
    edit: (value: string) => setEntry({ usdc, value }),
    choose: (next: boolean) => setEntry({ usdc: next, value: "" }),
    reset: () => setEntry(undefined),
    track: entry ? {} : {
      onChangeCapture: keep,
      onClickCapture: pick,
      onKeyDownCapture: (event: KeyboardEvent) => {
        if (event.key === "Enter" || event.key === " ") pick(event);
      },
    },
  };
}

export function CurrencyChoice({
  enabled,
  usdc,
  disabled,
  onChange,
}: {
  enabled?: boolean;
  usdc: boolean;
  disabled: boolean;
  onChange: (usdc: boolean) => void;
}) {
  if (!enabled && !usdc) return null;
  return (
    <MarketSelect
      ariaLabel="Currency"
      value={usdc ? "USDC" : "SOL"}
      disabled={disabled}
      options={[
        { value: "SOL", label: "SOL" },
        { value: "USDC", label: "USDC" },
      ]}
      onChange={(value) => onChange(value === "USDC")}
    />
  );
}

export function UsdcInput({
  label,
  value,
  disabled,
  onChange,
  transfer = false,
  price = false,
}: {
  label: string;
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
  transfer?: boolean;
  price?: boolean;
}) {
  const problem = useId();
  const invalid = !!value && !parseUsdc(value);
  return (
    <span className="market-field">
      {transfer && <span>{label}</span>}
      {price && <span>Price in USDC</span>}
      <input
        className="market-text"
        aria-label={label}
        aria-invalid={invalid || undefined}
        aria-describedby={invalid ? problem : undefined}
        inputMode="decimal"
        maxLength={21}
        placeholder="1.00 USDC"
        disabled={disabled}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
      {invalid && <small id={problem}>{value.includes(",") ? "Use a dot for the decimals, for example 1.50." : "Enter a positive amount with up to six decimal places."}</small>}
      <small>Fees and rent use SOL.</small>
    </span>
  );
}
