import type { ReactNode } from "react";
import type { RoutineTemplate } from "./routineForm.js";

/** An optically matched set drawn specifically for the routine template cards. */
const artwork: Record<RoutineTemplate["icon"], ReactNode> = {
  briefing: <>
    <rect x="4" y="3" width="16" height="18" rx="2.5" />
    <path d="m9 7-2 2 2 2m6-4 2 2-2 2M8 15h8m-8 3h5" />
  </>,
  health: <>
    <path d="M3 9V6a2 2 0 0 1 2-2h4l2 3h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V9Z" />
    <path d="M6 14h3l1.5-3 3 6 1.5-3h3" />
  </>,
  "pull-request": <>
    <circle cx="6" cy="5" r="2" />
    <circle cx="6" cy="19" r="2" />
    <circle cx="18" cy="19" r="2" />
    <path d="M6 7v10m12 0v-6a5 5 0 0 0-5-5h-2m3-3-3 3 3 3" />
  </>,
  issues: <>
    <rect x="3" y="3" width="18" height="18" rx="3" />
    <circle cx="7.5" cy="8" r=".8" fill="currentColor" stroke="none" />
    <circle cx="7.5" cy="12" r=".8" fill="currentColor" stroke="none" />
    <circle cx="7.5" cy="16" r=".8" fill="currentColor" stroke="none" />
    <path d="M11 8h6m-6 4h4m-4 4h6" />
  </>,
  dependencies: <>
    <path d="m12 2.5 9 5v9l-9 5-9-5v-9l9-5Z" />
    <path d="m3.5 7.8 8.5 4.7 8.5-4.7M12 12.5v9m-4.5-16.5 9 5v4" />
  </>,
  "release-notes": <>
    <path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-9M14 3v5a2 2 0 0 0 2 2h4L14 3Z" />
    <path d="M8 12h3m-3 4h8m-8-8h2" />
  </>,
  "flaky-tests": <>
    <path d="M9 3h6m-5 0v6l-5 8.5A2.3 2.3 0 0 0 7 21h10a2.3 2.3 0 0 0 2-3.5L14 9V3" />
    <path d="M7.5 14h9m-7 3 1.5 1.5 3-3" />
  </>,
  documentation: <>
    <path d="M12 5C9 3 5.5 3 3 4v15c2.5-1 6-1 9 1 3-2 6.5-2 9-1V4c-2.5-1-6-1-9 1Zm0 0v15" />
    <path d="M6 8h3m-3 4h3m6-4h3m-3 4h3" />
  </>,
};

export function RoutineTemplateIcon({ name }: { readonly name: RoutineTemplate["icon"] }) {
  return <svg
    className="routine-template-icon"
    data-routine-icon={name}
    width="18" height="18" viewBox="0 0 24 24"
    fill="none" stroke="currentColor" strokeWidth="1.6"
    strokeLinecap="round" strokeLinejoin="round"
    aria-hidden="true" focusable="false"
  >{artwork[name]}</svg>;
}

/** Schedule hints stay simpler than the card's main pictogram. */
export function RoutineScheduleIcon({ manual }: { readonly manual: boolean }) {
  return <svg
    data-routine-schedule={manual ? "manual" : "scheduled"}
    width="12" height="12" viewBox="0 0 16 16"
    fill="none" stroke="currentColor" strokeWidth="1.25"
    strokeLinecap="round" strokeLinejoin="round"
    aria-hidden="true" focusable="false"
  >{manual
      ? <path d="m5.5 3 7 5-7 5V3Z" />
      : <><circle cx="8" cy="8" r="5.75" /><path d="M8 4.5V8l2.5 1.5" /></>
    }</svg>;
}

/* Row-menu glyphs. Sized and stroked like the action icons the session menu
   uses, so the two menus read as the same control. */
function RowIcon({ children }: { readonly children: ReactNode }): ReactNode {
  return <svg
    className="ui-icon-svg"
    width="16" height="16" viewBox="0 0 16 16"
    fill="none" stroke="currentColor" strokeWidth="1.4"
    strokeLinecap="round" strokeLinejoin="round"
    aria-hidden="true" focusable="false"
  >{children}</svg>;
}

export function RoutineRunIcon(): ReactNode {
  return <RowIcon><path d="M5.5 3.6v8.8l7-4.4-7-4.4Z" /></RowIcon>;
}

export function RoutinePauseIcon(): ReactNode {
  return <RowIcon><path d="M6 3.5v9M10 3.5v9" /></RowIcon>;
}

export function RoutineHistoryIcon(): ReactNode {
  return <RowIcon><path d="M8 4.2V8l2.6 1.6" /><path d="M2.6 8a5.4 5.4 0 1 0 1.6-3.8" /><path d="M2.4 3v2.6H5" /></RowIcon>;
}
