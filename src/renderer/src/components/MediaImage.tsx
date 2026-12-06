import { useEffect, useRef, useState, type ReactNode } from "react";

export const mediaSrc = (path: string): string =>
  `agenc-media://${encodeURIComponent(path)}`;

const MEDIA_LOAD_RETRIES = 4;

/**
 * Generated media is still being written while the turn streams, so the
 * first load of a fresh file often fails. Retry before calling it broken:
 * hiding the tile on the first error (with an inline style React never
 * clears) used to kill the viewer for the rest of the turn.
 */
export function MediaImage({
  path,
  onBroken,
  onClick,
  alt = "",
  resolveSrc = mediaSrc,
}: {
  readonly path: string;
  readonly alt?: string;
  readonly resolveSrc?: (path: string) => string;
  readonly onBroken: (path: string) => void;
  readonly onClick?: () => void;
}): ReactNode {
  const [attempt, setAttempt] = useState(0);
  const timerRef = useRef<number | undefined>(undefined);
  useEffect(() => {
    setAttempt(0);
  }, [path]);
  useEffect(() => () => window.clearTimeout(timerRef.current), []);
  return (
    <img
      src={attempt === 0 ? resolveSrc(path) : `${resolveSrc(path)}?take=${attempt}`}
      alt={alt}
      title={path}
      onError={() => {
        if (attempt >= MEDIA_LOAD_RETRIES) {
          onBroken(path);
          return;
        }
        window.clearTimeout(timerRef.current);
        timerRef.current = window.setTimeout(
          () => setAttempt((value) => value + 1),
          220 + attempt * 260,
        );
      }}
      {...(onClick !== undefined ? { onClick } : {})}
    />
  );
}
