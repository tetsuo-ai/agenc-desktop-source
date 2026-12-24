/**
 * App-styled dropdown replacing native <select> (whose option list is OS
 * chrome and clashes with the design): rounded trigger + floating menu
 * with hover/selected states.
 *
 * The open menu is drawn on a fixed layer, so no card, panel or scrolling
 * box it sits in cuts it off (a provider card's sub-agent effort showed only
 * its first choice). It stays where it is in the page, so keys, focus and
 * blur work as before, and it keeps the size and side the stylesheet gives
 * it. It opens above its trigger when there is no room below and more above,
 * moves left or right to stay in the window, and follows the trigger when a
 * box around it scrolls.
 */

import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from "react";

import { icons } from "../icons.js";
import { UiIcon } from "./UiIcon.js";
import { DropdownChevron } from "./DropdownChevron.js";
import { timelineEnabled } from "../timeline.js";
import { leaveMenu } from "../chatKeyboard.js";
import { placeSelectMenu, rootZoom, type SelectMenuPlacement } from "./selectMenuPlacement.js";

/** Where the stylesheet lays the open menu out, relative to the select's own box (CSS pixels). */
interface NaturalMenu { readonly x: number; readonly y: number; readonly width: number; readonly height: number }

/** The fixed layer's inline style for a placement, relative to the box that holds fixed descendants. */
function layerStyle(place: SelectMenuPlacement & { readonly originLeft: number; readonly originTop: number }): CSSProperties {
  return {
    position: "fixed",
    top: place.top - place.originTop,
    left: place.left - place.originLeft,
    right: "auto",
    bottom: "auto",
    // The width the stylesheet gave it, kept: a percentage on the fixed layer would be the window's.
    width: place.width,
    minWidth: 0,
    maxWidth: "none",
    ...(place.maxHeight !== null ? { maxHeight: place.maxHeight } : {}),
  };
}

export interface SelectOption {
  readonly value: string;
  readonly label: string;
  /** Listed, but it cannot be picked. */
  readonly disabled?: boolean;
}

/** A key that belongs to an input method composition, not to the list. */
function isComposing({ nativeEvent }: KeyboardEvent): boolean {
  return nativeEvent.isComposing || nativeEvent.keyCode === 229;
}

/** A single letter typed on its own: not a shortcut and not part of an input method composition. Shift is allowed. */
function isTypeahead(event: KeyboardEvent): boolean {
  return !event.ctrlKey && !event.metaKey && !event.altKey && !isComposing(event) && /^\p{L}$/u.test(event.key);
}

const ORIGIN_STYLE: CSSProperties = { position: "fixed", top: 0, left: 0, width: 0, height: 0, visibility: "hidden", pointerEvents: "none" };

export function Select({
  value,
  options,
  onChange,
  ariaLabel,
  disabled = false,
  className,
}: {
  readonly value: string;
  readonly options: readonly SelectOption[];
  readonly onChange: (value: string) => void;
  readonly ariaLabel?: string;
  /** The trigger cannot open while this is true (an open list closes). */
  readonly disabled?: boolean;
  /** Added to the root, for a caller's own sizing. */
  readonly className?: string;
}): ReactNode {
  const [open, setOpen] = useState(false);
  const look = timelineEnabled();
  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  /** A point fixed at the top left of the box that holds fixed descendants: the window, or a transformed dialog. */
  const originRef = useRef<HTMLSpanElement | null>(null);
  const naturalRef = useRef<NaturalMenu | null>(null);
  const [place, setPlace] = useState<(SelectMenuPlacement & { readonly originLeft: number; readonly originTop: number }) | null>(null);
  const menuId = useId();
  const current = options.find((option) => option.value === value);
  const [active, setActive] = useState<string | null>(null);
  const tabStop = active ?? current?.value ?? options[0]?.value;
  /** The entries that can be picked, in the order of `options`. */
  const pickable = (): HTMLButtonElement[] => Array.from(rootRef.current?.querySelectorAll<HTMLButtonElement>('[role="option"]') ?? [])
    .filter((_, index) => options[index]?.disabled !== true);
  // Placed before the first paint, and again whenever the window resizes or a box around the trigger scrolls.
  useLayoutEffect(() => {
    if (!open) {
      naturalRef.current = null;
      setPlace(null);
      return undefined;
    }
    const position = (): void => {
      const root = rootRef.current;
      const menu = menuRef.current;
      const trigger = triggerRef.current;
      const origin = originRef.current;
      if (root === null || menu === null || trigger === null || origin === null) return;
      // Read once, while the menu is still where the stylesheet puts it. Offsets and the used size ignore its opening
      // animation; the size keeps its fraction, rounded up, or a label one hair too wide would end in an ellipsis.
      if (naturalRef.current === null) {
        const size = getComputedStyle(menu);
        naturalRef.current = { x: menu.offsetLeft, y: menu.offsetTop,
          width: Math.ceil(parseFloat(size.width) || menu.offsetWidth), height: Math.ceil(parseFloat(size.height) || menu.offsetHeight) };
      }
      const natural = naturalRef.current;
      const zoom = rootZoom();
      const rootBox = root.getBoundingClientRect();
      const triggerBox = trigger.getBoundingClientRect();
      const originBox = origin.getBoundingClientRect();
      const next = {
        ...placeSelectMenu(
          { left: triggerBox.left / zoom, top: triggerBox.top / zoom, width: triggerBox.width / zoom, height: triggerBox.height / zoom },
          { left: rootBox.left / zoom + natural.x, top: rootBox.top / zoom + natural.y, width: natural.width, height: natural.height },
          { width: window.innerWidth / zoom, height: window.innerHeight / zoom },
        ),
        originLeft: originBox.left / zoom,
        originTop: originBox.top / zoom,
      };
      setPlace((shown) => shown !== null && (Object.keys(next) as (keyof typeof next)[])
        .every((key) => next[key] === shown[key]) ? shown : next);
    };
    position();
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    return () => {
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, true);
    };
  }, [open]);
  useEffect(() => {
    if (open) {
      const entries = pickable();
      (entries.find(entry => entry.getAttribute("aria-selected") === "true") ?? entries[0])?.focus();
    } else setActive(null);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent): void => {
      if (
        rootRef.current !== null &&
        event.target instanceof Node &&
        !rootRef.current.contains(event.target)
      ) {
        setOpen(false);
      }
    };
    window.addEventListener("mousedown", onPointerDown);
    return () => window.removeEventListener("mousedown", onPointerDown);
  }, [open]);

  const choose = (option: SelectOption): void => {
    if (disabled || option.disabled === true) return;
    onChange(option.value);
    setOpen(false);
    triggerRef.current?.focus();
  };
  /** Focus, without picking, the next entry after the focused one whose label starts with `letter`. */
  const focusByLetter = (letter: string): void => {
    const buttons = pickable();
    const entries = options.filter((each) => each.disabled !== true);
    const from = buttons.findIndex(button => button === document.activeElement);
    const wanted = letter.toLocaleLowerCase();
    for (let step = 1; step <= entries.length; step += 1) {
      const next = (from + step) % entries.length;
      const option = entries[next]!;
      if (!option.label.trimStart().toLocaleLowerCase().startsWith(wanted)) continue;
      setActive(option.value);
      buttons[next]?.focus();
      return;
    }
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (open && isComposing(event)) {
      // Escape ends the composition: it closes neither this list nor anything behind it.
      if (event.key === "Escape") event.stopPropagation();
      return;
    }
    if (look && open && leaveMenu(event, rootRef.current?.querySelector(".select-trigger") ?? null, () => setOpen(false))) return;
    if (event.key === "Escape" && open) {
      event.preventDefault(); event.stopPropagation(); setOpen(false);
      rootRef.current?.querySelector<HTMLButtonElement>(".select-trigger")?.focus();
    }
    if (open && !disabled && isTypeahead(event)) {
      // The open list keeps the letter, matched or not, so nothing behind it acts on it.
      event.preventDefault(); event.stopPropagation();
      focusByLetter(event.key);
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    if (disabled) return;
    if (!open) { setOpen(true); return; }
    const buttons = pickable();
    const currentIndex = buttons.findIndex(button => button === document.activeElement);
    const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1
      : (currentIndex + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length;
    const option = options.filter((each) => each.disabled !== true)[next];
    if (option) setActive(option.value);
    buttons[next]?.focus();
  };

  return (
    <div className={className === undefined ? "select" : `select ${className}`} ref={rootRef} onKeyDown={onKeyDown} onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
    }}>
      <button
        ref={triggerRef}
        type="button"
        className="select-trigger"
        role="combobox"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-label={ariaLabel}
        aria-describedby={ariaLabel ? `${menuId}-value` : undefined}
        aria-controls={open ? menuId : undefined}
        aria-expanded={open}
        onClick={() => { if (!disabled) setOpen((current) => !current); }}
      >
        <span className="select-label" id={`${menuId}-value`}>{current?.label ?? value}</span>
        <DropdownChevron className="select-settings-chevron" />
        <span className={`chevron ${open ? "up" : "down"}`}>
          <UiIcon src={icons.chevron} size={14} />
        </span>
      </button>
      {open && <span ref={originRef} aria-hidden="true" style={ORIGIN_STYLE} />}
      {open && (
        <div className="select-menu" id={menuId} role="listbox" aria-label={ariaLabel}
          aria-labelledby={ariaLabel ? undefined : `${menuId}-value`} ref={menuRef}
          {...(place !== null ? { style: layerStyle(place), "data-side": place.up ? "top" : "bottom" } : {})}>
          {options.map((option) => (
            <button
              type="button"
              key={option.value}
              role="option"
              disabled={option.disabled}
              aria-label={option.label}
              tabIndex={look ? (tabStop === option.value ? 0 : -1) : undefined}
              onFocus={() => setActive(option.value)}
              aria-selected={option.value === value}
              className={`select-option ${option.value === value ? "selected" : ""}`}
              onKeyDown={event => {
                if (event.key !== "Enter" && event.key !== " ") return;
                // Prevented even while composing, or the button would click itself.
                event.preventDefault();
                event.stopPropagation();
                if (!isComposing(event)) choose(option);
              }}
              onClick={() => choose(option)}
            >
              <span className="select-option-label">{option.label}</span>
              {option.value === value && <span className="select-check" aria-hidden="true">✓</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
