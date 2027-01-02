import {
  useLayoutEffect,
  useRef,
  type KeyboardEvent,
  type ReactNode,
} from "react";

export interface PluginTabOption<Value extends string> {
  readonly value: Value;
  readonly label: ReactNode;
  readonly disabled?: boolean;
}

export function PluginTabs<Value extends string>({
  value,
  options,
  ariaLabel,
  mode = "tabs",
  idPrefix,
  className,
  disabled = false,
  onChange,
}: {
  readonly value: Value;
  readonly options: readonly PluginTabOption<Value>[];
  readonly ariaLabel: string;
  readonly mode?: "tabs" | "filters";
  readonly idPrefix?: string;
  readonly className?: string;
  readonly disabled?: boolean;
  readonly onChange: (value: Value) => void;
}): ReactNode {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const optionRefs = useRef(new Map<Value, HTMLButtonElement>());
  const lastMeasurementRef = useRef("");
  const optionValues = options.map((option) => option.value).join("\u0000");

  useLayoutEffect(() => {
    const root = rootRef.current;
    const active = optionRefs.current.get(value);
    if (root === null || active === undefined) return;

    const measure = (): void => {
      const nextMeasurement = `${active.offsetLeft}:${active.offsetWidth}`;
      if (lastMeasurementRef.current !== nextMeasurement) {
        root.style.setProperty("--plugin-tab-x", `${active.offsetLeft}px`);
        root.style.setProperty("--plugin-tab-w", `${active.offsetWidth}px`);
        lastMeasurementRef.current = nextMeasurement;
      }
      root.dataset.indicatorReady = "true";
    };

    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    for (const option of optionRefs.current.values()) observer.observe(option);
    return () => observer.disconnect();
  }, [optionValues, value]);

  const selectAdjacent = (
    event: KeyboardEvent<HTMLButtonElement>,
    currentIndex: number,
  ): void => {
    if (mode !== "tabs") return;
    // A modified or already handled key belongs to whoever owns it.
    if (event.defaultPrevented) return;
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    const direction =
      event.key === "ArrowRight"
        ? 1
        : event.key === "ArrowLeft"
          ? -1
          : 0;
    const edgeIndex = event.key === "Home" ? 0 : event.key === "End" ? options.length - 1 : -1;
    if (direction === 0 && edgeIndex < 0) return;

    event.preventDefault();
    let nextIndex = edgeIndex >= 0 ? edgeIndex : currentIndex;
    for (let checked = 0; checked < options.length; checked += 1) {
      if (edgeIndex < 0) {
        nextIndex = (nextIndex + direction + options.length) % options.length;
      }
      const next = options[nextIndex];
      if (next !== undefined && !disabled && next.disabled !== true) {
        onChange(next.value);
        optionRefs.current.get(next.value)?.focus();
        return;
      }
      if (edgeIndex >= 0) {
        nextIndex = (nextIndex + (event.key === "Home" ? 1 : -1) + options.length) % options.length;
      }
    }
  };

  return (
    <div
      ref={rootRef}
      className={`plugin-sliding-tabs${className === undefined ? "" : ` ${className}`}`}
      role={mode === "tabs" ? "tablist" : "group"}
      aria-label={ariaLabel}
      aria-orientation={mode === "tabs" ? "horizontal" : undefined}
    >
      <span className="plugin-tab-indicator" aria-hidden="true" />
      {options.map((option, index) => {
        const active = option.value === value;
        const optionDisabled = disabled || option.disabled === true;
        return (
          <button
            key={option.value}
            ref={(node) => {
              if (node === null) optionRefs.current.delete(option.value);
              else optionRefs.current.set(option.value, node);
            }}
            type="button"
            id={
              mode === "tabs" && idPrefix !== undefined
                ? `${idPrefix}-tab-${option.value}`
                : undefined
            }
            role={mode === "tabs" ? "tab" : undefined}
            aria-selected={mode === "tabs" ? active : undefined}
            aria-controls={
              mode === "tabs" && idPrefix !== undefined
                ? `${idPrefix}-panel-${option.value}`
                : undefined
            }
            aria-pressed={mode === "filters" ? active : undefined}
            tabIndex={mode === "tabs" ? (active ? 0 : -1) : undefined}
            className={active ? "active" : ""}
            disabled={optionDisabled}
            onClick={() => onChange(option.value)}
            onKeyDown={(event) => selectAdjacent(event, index)}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
