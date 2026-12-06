/** A clock with one return arrow, kept open and legible at sidebar sizes. */
export function RoutinesIcon({ size = 18 }: { readonly size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
    <path d="M4.6 7.8A8.5 8.5 0 1 1 3.5 12" />
    <path d="M4.6 3.8v4h4M12 7.5V12l3 2" />
  </svg>;
}
