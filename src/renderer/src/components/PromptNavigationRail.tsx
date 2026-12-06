import {
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from "react";

export type PromptNavigationBehavior = "smooth" | "instant";

export interface PromptNavigationItem {
  readonly id: string;
  readonly label: string;
  /** The first useful assistant copy after this prompt, when available. */
  readonly preview?: string;
}

export const PROMPT_NAVIGATION_MIN_ITEMS = 4;
export const PROMPT_NAVIGATION_PREVIEW_DELAY_MS = 150;
export const PROMPT_NAVIGATION_SCRUB_THRESHOLD_PX = 4;
export const PROMPT_NAVIGATION_PREVIEW_ESTIMATED_HEIGHT_PX = 144;
export const PROMPT_NAVIGATION_PREVIEW_VIEWPORT_MARGIN_PX = 12;

/** The nearest marker remains selectable while the pointer is in a gap. */
export function nearestPromptMarkerIndex(
  pointerY: number,
  markerCenters: readonly number[],
): number | null {
  if (!Number.isFinite(pointerY) || markerCenters.length === 0) return null;
  let nearestIndex: number | null = null;
  let nearestDistance = Number.POSITIVE_INFINITY;
  for (let index = 0; index < markerCenters.length; index += 1) {
    const center = markerCenters[index];
    if (center === undefined || !Number.isFinite(center)) continue;
    const distance = Math.abs(pointerY - center);
    if (distance < nearestDistance) {
      nearestDistance = distance;
      nearestIndex = index;
    }
  }
  return nearestIndex;
}

/** Vertical center of a marker in coordinates local to the rail. */
export function promptPreviewTop(
  markerTop: number,
  markerHeight: number,
  railTop: number,
): number {
  return markerTop - railTop + markerHeight / 2;
}

/** Keep the preview's estimated box inside the viewport at either edge. */
export function clampPromptPreviewTop(
  localTop: number,
  railTop: number,
  viewportHeight: number,
  previewHeight = PROMPT_NAVIGATION_PREVIEW_ESTIMATED_HEIGHT_PX,
  viewportMargin = PROMPT_NAVIGATION_PREVIEW_VIEWPORT_MARGIN_PX,
): number {
  if (
    !Number.isFinite(localTop) ||
    !Number.isFinite(railTop) ||
    !Number.isFinite(viewportHeight)
  ) {
    return localTop;
  }
  const halfHeight = Math.max(0, previewHeight) / 2;
  const minimumCenter = Math.max(0, viewportMargin) + halfHeight;
  const maximumCenter = Math.max(
    minimumCenter,
    viewportHeight - Math.max(0, viewportMargin) - halfHeight,
  );
  const viewportCenter = Math.min(
    maximumCenter,
    Math.max(minimumCenter, railTop + localTop),
  );
  return viewportCenter - railTop;
}

interface PointerStart {
  readonly pointerId: number;
  readonly x: number;
  readonly y: number;
  scrubbing: boolean;
}

interface OpenPreview {
  readonly index: number;
  readonly top: number;
}

type TranscriptRef = RefObject<HTMLDivElement | null>;
type ScrollToPrompt = (id: string, behavior: PromptNavigationBehavior) => boolean;

export function usePromptRailViewport(
  containerRef: TranscriptRef | null,
  promptNavigationItems: readonly PromptNavigationItem[],
  sessionKey: string | undefined,
  scrollTo: ScrollToPrompt,
) {
  const [promptRailVisible, setPromptRailVisible] = useState(false);
  const [visiblePromptIds, setVisiblePromptIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const promptNavigationKey = containerRef && promptNavigationItems
    .map((item) => item.id)
    .join("\u001f");
  /* Codex's turn rail only appears when there are enough prompts to make it
     useful and the centered transcript leaves a real gutter for it. Keep the
     rail outside the scroller, but observe the prompt anchors inside it so the
     yellow tick always follows what is actually visible. */
  useEffect(() => {
    if (containerRef === null) return;
    const container = containerRef.current;
    if (container === null || promptNavigationItems.length < 4) {
      setPromptRailVisible(false);
      setVisiblePromptIds(new Set());
      return;
    }
    const inner = container.querySelector<HTMLElement>(".transcript-inner");
    const promptIds = new Set(promptNavigationItems.map((item) => item.id));
    const promptElements = Array.from(
      container.querySelectorAll<HTMLElement>(
        ".msg-user-wrap[data-item-id]",
      ),
    ).filter((element) => {
      const id = element.dataset.itemId;
      return id !== undefined && promptIds.has(id);
    });

    if (inner === null || promptElements.length < 4) {
      setPromptRailVisible(false);
      setVisiblePromptIds(new Set());
      return;
    }

    const intersectionById = new Map<string, boolean>();
    const publishVisiblePrompts = (): void => {
      const next = new Set<string>();
      for (const element of promptElements) {
        const id = element.dataset.itemId;
        if (id !== undefined && intersectionById.get(id) === true) next.add(id);
      }
      setVisiblePromptIds((current) => {
        if (
          current.size === next.size &&
          [...current].every((id) => next.has(id))
        ) {
          return current;
        }
        return next;
      });
    };

    const intersectionObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const element = entry.target as HTMLElement;
          const id = element.dataset.itemId;
          if (id !== undefined) {
            intersectionById.set(id, entry.isIntersecting);
          }
        }
        publishVisiblePrompts();
      },
      {
        root: container,
        rootMargin: "-16px 0px 0px 0px",
        threshold: 0,
      },
    );
    for (const element of promptElements) intersectionObserver.observe(element);

    const measureGutter = (): void => {
      const gutter =
        inner.getBoundingClientRect().left -
        container.getBoundingClientRect().left;
      setPromptRailVisible(gutter >= 48);
    };
    const resizeObserver = new ResizeObserver(measureGutter);
    resizeObserver.observe(container);
    resizeObserver.observe(inner);
    measureGutter();

    return () => {
      intersectionObserver.disconnect();
      resizeObserver.disconnect();
    };
  }, [containerRef, promptNavigationKey, sessionKey]);

  const onNavigate = (id: string, behavior: PromptNavigationBehavior) => {
    if (scrollTo(id, behavior)) setVisiblePromptIds(new Set([id]));
  };
  return { visible: promptRailVisible, activeIds: visiblePromptIds, onNavigate };
}

/** Scrolling updates the chat's rail without rendering its transcript rows again. */
export function ChatPromptNavigationRail({ containerRef, sessionKey, items, onNavigate }: {
  readonly containerRef: TranscriptRef;
  readonly sessionKey?: string;
  readonly items: readonly PromptNavigationItem[];
  readonly onNavigate: ScrollToPrompt;
}): ReactNode {
  const viewport = usePromptRailViewport(containerRef, items, sessionKey, onNavigate);
  return <PromptNavigationRail {...viewport} labelled items={items} />;
}

export function PromptNavigationRail({
  items,
  activeIds,
  visible,
  labelled = false,
  onNavigate,
}: {
  readonly items: readonly PromptNavigationItem[];
  readonly activeIds: ReadonlySet<string>;
  readonly visible: boolean;
  readonly labelled?: boolean;
  readonly onNavigate: (id: string, behavior: PromptNavigationBehavior) => void;
}): ReactNode {
  const railId = useId().replaceAll(":", "");
  const railRef = useRef<HTMLElement | null>(null);
  const listRef = useRef<HTMLOListElement | null>(null);
  const markerRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const pointerStartRef = useRef<PointerStart | null>(null);
  const lastScrubbedIdRef = useRef<string | null>(null);
  const suppressClickRef = useRef(false);
  const suppressClickTimerRef = useRef<number | null>(null);
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);
  const [focusedIndex, setFocusedIndex] = useState<number | null>(null);
  const [scrubbing, setScrubbing] = useState(false);
  const [openPreview, setOpenPreview] = useState<OpenPreview | null>(null);
  /* Where the reader asked to be, which outranks where the viewport drifted. */
  const [navigatedId, setNavigatedId] = useState<string | null>(null);

  const canRender = visible && items.length >= PROMPT_NAVIGATION_MIN_ITEMS;
  const requestedFocalIndex = hoveredIndex ?? focusedIndex;
  const focalIndex =
    canRender &&
    requestedFocalIndex !== null &&
    requestedFocalIndex >= 0 &&
    requestedFocalIndex < items.length
      ? requestedFocalIndex
      : null;
  const previewTargetIndex = scrubbing ? null : focalIndex;
  const previewTargetId =
    previewTargetIndex === null ? undefined : items[previewTargetIndex]?.id;
  /*
   * The rail marks a position, and a position is one place. `activeIds` holds
   * every prompt the viewport currently shows, so painting all of them lit a
   * run of markers at once and said nothing about where the reader is. The
   * deepest visible prompt is the one being worked on, so that is the one
   * marker that reads as current.
   */
  const lastActiveIndex = items.reduce(
    (activeIndex, item, index) =>
      activeIds.has(item.id) ? index : activeIndex,
    -1,
  );
  const navigatedIndex = items.findIndex((item) => item.id === navigatedId);
  /*
   * A deliberate jump wins while its prompt is still on screen; once the reader
   * scrolls away from it the deepest visible prompt takes the mark back.
   */
  const currentIndex =
    navigatedIndex >= 0 && activeIds.has(items[navigatedIndex]!.id)
      ? navigatedIndex
      : lastActiveIndex >= 0
        ? lastActiveIndex
        : null;

  useEffect(() => {
    if (canRender) return;
    pointerStartRef.current = null;
    lastScrubbedIdRef.current = null;
    setHoveredIndex(null);
    setFocusedIndex(null);
    setScrubbing(false);
    setOpenPreview(null);
  }, [canRender]);

  useEffect(() => {
    setOpenPreview(null);
    if (previewTargetIndex === null) return;
    const marker = markerRefs.current[previewTargetIndex];
    const rail = railRef.current;
    if (marker === null || marker === undefined || rail === null) return;

    const timer = window.setTimeout(() => {
      const markerRect = marker.getBoundingClientRect();
      const railRect = rail.getBoundingClientRect();
      const naturalTop = promptPreviewTop(
        markerRect.top,
        markerRect.height,
        railRect.top,
      );
      setOpenPreview({
        index: previewTargetIndex,
        top: clampPromptPreviewTop(
          naturalTop,
          railRect.top,
          window.innerHeight,
        ),
      });
    }, PROMPT_NAVIGATION_PREVIEW_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [previewTargetId, previewTargetIndex]);

  /* Dense histories fit by tightening the space between strokes. Beyond the
     minimum spacing, follow the active prompt inside the bounded scroller. */
  useEffect(() => {
    if (!canRender || scrubbing || lastActiveIndex < 0) return;
    const list = listRef.current;
    const marker = markerRefs.current[lastActiveIndex];
    if (list === null || marker === null || marker === undefined) return;
    const markerTop = marker.offsetTop;
    const markerBottom = markerTop + marker.offsetHeight;
    const safeTop = list.scrollTop + 8;
    const safeBottom = list.scrollTop + list.clientHeight - 8;
    const behavior = window.matchMedia("(prefers-reduced-motion: reduce)").matches
      ? "instant"
      : "smooth";
    if (markerTop < safeTop) {
      list.scrollTo({ top: Math.max(0, markerTop - 8), behavior });
    } else if (markerBottom > safeBottom) {
      list.scrollTo({
        top: markerBottom - list.clientHeight + 8,
        behavior,
      });
    }
  }, [canRender, items.length, lastActiveIndex, scrubbing]);

  useEffect(
    () => () => {
      if (suppressClickTimerRef.current !== null) {
        window.clearTimeout(suppressClickTimerRef.current);
      }
    },
    [],
  );

  if (!canRender) return null;

  const markerCenters = (): readonly number[] =>
    markerRefs.current.slice(0, items.length).map((marker) => {
      if (marker === null) return Number.NaN;
      const rect = marker.getBoundingClientRect();
      return rect.top + rect.height / 2;
    });

  const scrubAt = (clientY: number): void => {
    const index = nearestPromptMarkerIndex(clientY, markerCenters());
    if (index === null) return;
    setHoveredIndex(index);
    const item = items[index];
    if (item === undefined || item.id === lastScrubbedIdRef.current) return;
    lastScrubbedIdRef.current = item.id;
    setNavigatedId(item.id);
    onNavigate(item.id, "instant");
  };

  const beginPointer = (
    event: ReactPointerEvent<HTMLButtonElement>,
  ): void => {
    if (!event.isPrimary || event.button !== 0) return;
    pointerStartRef.current = {
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      scrubbing: false,
    };
    lastScrubbedIdRef.current = null;
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // A synthetic event or an already-cancelled pointer may not capture.
    }
  };

  const movePointer = (
    event: ReactPointerEvent<HTMLButtonElement>,
  ): void => {
    const start = pointerStartRef.current;
    if (start === null || start.pointerId !== event.pointerId) return;
    if (!start.scrubbing) {
      const travelled = Math.hypot(
        event.clientX - start.x,
        event.clientY - start.y,
      );
      if (travelled < PROMPT_NAVIGATION_SCRUB_THRESHOLD_PX) return;
      start.scrubbing = true;
      setScrubbing(true);
    }
    if (event.cancelable) event.preventDefault();
    scrubAt(event.clientY);
  };

  const finishPointer = (
    event: ReactPointerEvent<HTMLButtonElement>,
  ): void => {
    const start = pointerStartRef.current;
    if (start === null || start.pointerId !== event.pointerId) return;
    pointerStartRef.current = null;
    setScrubbing(false);
    try {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    } catch {
      // Pointer capture can disappear before pointercancel reaches React.
    }
    const railRect = railRef.current?.getBoundingClientRect();
    if (
      railRect !== undefined &&
      (event.clientX < railRect.left ||
        event.clientX > railRect.right ||
        event.clientY < railRect.top ||
        event.clientY > railRect.bottom)
    ) {
      setHoveredIndex(null);
    }
    if (!start.scrubbing) return;
    suppressClickRef.current = true;
    if (suppressClickTimerRef.current !== null) {
      window.clearTimeout(suppressClickTimerRef.current);
    }
    suppressClickTimerRef.current = window.setTimeout(() => {
      suppressClickRef.current = false;
      suppressClickTimerRef.current = null;
    }, 0);
  };

  const cancelPointer = (
    event: ReactPointerEvent<HTMLButtonElement>,
  ): void => {
    const start = pointerStartRef.current;
    if (start === null || start.pointerId !== event.pointerId) return;
    pointerStartRef.current = null;
    lastScrubbedIdRef.current = null;
    setScrubbing(false);
  };

  const moveKeyboardFocus = (
    event: ReactKeyboardEvent<HTMLButtonElement>,
    index: number,
  ): void => {
    const lastIndex = items.length - 1;
    const nextIndex =
      event.key === "ArrowDown" || event.key === "ArrowRight"
        ? Math.min(lastIndex, index + 1)
        : event.key === "ArrowUp" || event.key === "ArrowLeft"
          ? Math.max(0, index - 1)
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? lastIndex
              : null;
    if (nextIndex === null) return;
    event.preventDefault();
    markerRefs.current[nextIndex]?.focus();
  };

  const previewItem =
    openPreview === null ? undefined : items[openPreview.index];
  const previewId =
    openPreview === null
      ? undefined
      : `${railId}-prompt-preview-${openPreview.index}`;

  return (
    <nav
      ref={railRef}
      className="prompt-navigation-rail"
      aria-label="User messages"
      style={{ "--prompt-count": items.length } as CSSProperties}
      data-scrubbing={scrubbing ? "true" : undefined}
      onPointerLeave={() => {
        if (pointerStartRef.current === null) setHoveredIndex(null);
      }}
    >
      {labelled && <span className="prompt-navigation-label" aria-hidden="true">messages</span>}
      <ol ref={listRef} className="prompt-navigation-list">
        {items.map((item, index) => {
          const active = currentIndex === index;
          const markerPreviewId =
            openPreview?.index === index ? previewId : undefined;
          return (
            <li className="prompt-navigation-marker-track" key={item.id}>
              <button
                ref={(node) => {
                  markerRefs.current[index] = node;
                }}
                type="button"
                className="prompt-navigation-marker"
                aria-label={`Go to user message ${index + 1}: ${item.label}`}
                aria-current={active ? "location" : undefined}
                aria-describedby={markerPreviewId}
                data-active={active ? "true" : undefined}
                data-focal={focalIndex === index ? "true" : undefined}
                data-prompt-id={item.id}
                onPointerEnter={() => setHoveredIndex(index)}
                onPointerDown={beginPointer}
                onPointerMove={movePointer}
                onPointerUp={finishPointer}
                onPointerCancel={cancelPointer}
                onFocus={() => setFocusedIndex(index)}
                onBlur={() => setFocusedIndex(null)}
                onKeyDown={(event) => moveKeyboardFocus(event, index)}
                onClick={(event) => {
                  if (suppressClickRef.current) {
                    event.preventDefault();
                    suppressClickRef.current = false;
                    if (suppressClickTimerRef.current !== null) {
                      window.clearTimeout(suppressClickTimerRef.current);
                      suppressClickTimerRef.current = null;
                    }
                    return;
                  }
                  setNavigatedId(item.id);
                  onNavigate(
                    item.id,
                    window.matchMedia("(prefers-reduced-motion: reduce)").matches
                      ? "instant"
                      : "smooth",
                  );
                }}
              >
                <svg
                  className="prompt-navigation-marker-symbol"
                  viewBox="0 0 12 2"
                  preserveAspectRatio="none"
                  fill="none"
                  aria-hidden="true"
                  focusable="false"
                >
                  <line
                    x1="1.5"
                    y1="1"
                    x2="10.5"
                    y2="1"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                    vectorEffect="non-scaling-stroke"
                  />
                </svg>
              </button>
            </li>
          );
        })}
      </ol>
      {openPreview !== null && previewItem !== undefined && (
        <div
          id={previewId}
          className="prompt-navigation-preview"
          role="tooltip"
          style={
            {
              ["--prompt-preview-top" as never]: `${openPreview.top}px`,
            } as CSSProperties
          }
        >
          <header className="prompt-navigation-preview-head">
            <span
              className="prompt-navigation-preview-position"
              aria-label={`message ${openPreview.index + 1} of ${items.length}`}
            >
              {openPreview.index + 1}
              <span aria-hidden="true"> / </span>
              <span className="prompt-navigation-preview-total">{items.length}</span>
            </span>
            {currentIndex === openPreview.index && (
              <span className="prompt-navigation-preview-badge">Current</span>
            )}
          </header>
          <div className="prompt-navigation-preview-title">
            {previewItem.label}
          </div>
          {previewItem.preview === undefined ? (
            <div
              className="prompt-navigation-preview-skeleton"
              aria-label="Response preview loading"
            >
              {Array.from({ length: 4 }, (_, index) => (
                <span key={index} aria-hidden="true" />
              ))}
            </div>
          ) : (
            <div className="prompt-navigation-preview-body">
              {previewItem.preview}
            </div>
          )}
        </div>
      )}
    </nav>
  );
}
