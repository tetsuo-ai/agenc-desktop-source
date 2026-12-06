import type { ReactNode } from "react";

/** The original Providers selector caret, shared by Settings controls. */
export function DropdownChevron({ className }: { readonly className?: string }): ReactNode {
  return <svg className={className} viewBox="0 0 16 16" width="11" height="11" aria-hidden="true">
    <path d="m4.5 6.5 3.5 3.5 3.5-3.5" fill="none" stroke="currentColor"
      strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
  </svg>;
}
