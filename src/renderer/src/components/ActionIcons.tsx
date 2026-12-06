import type { ReactNode } from "react";
import "./ui-icon.css";

/** The app's compact vertical overflow mark, shared by row action buttons. */
export function OverflowIcon(): ReactNode {
  return (
    <svg className="ui-icon-svg" data-ui-icon="overflow" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
      <circle cx="8" cy="3.2" r="1.35" fill="currentColor" />
      <circle cx="8" cy="8" r="1.35" fill="currentColor" />
      <circle cx="8" cy="12.8" r="1.35" fill="currentColor" />
    </svg>
  );
}

/** Workspace folder used wherever a project is represented. */
export function FolderIcon({
  open = false,
}: {
  readonly open?: boolean;
}): ReactNode {
  return (
    <svg className="ui-icon-svg" data-ui-icon={open ? "folder-open" : "folder"} viewBox="0 0 18 18" width="16" height="16" aria-hidden="true" focusable="false">
      {open ? (
        <path
          d="M2.5 6.3h12.9l-1.2 7.3H3.7L2.5 6.3Zm.7 0V4.7c0-.7.5-1.2 1.2-1.2h3l1.3 1.4h4.8c.7 0 1.2.5 1.2 1.2v.2"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.4"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ) : (
        <path
          d="M2.7 5c0-.8.6-1.4 1.4-1.4h3.1L8.6 5h5.3c.8 0 1.4.6 1.4 1.4v6.3c0 .8-.6 1.4-1.4 1.4H4.1c-.8 0-1.4-.6-1.4-1.4V5Z"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.4"
          strokeLinejoin="round"
        />
      )}
    </svg>
  );
}

/** Compact diagonal pushpin used for session pinning actions and state. */
export function PinIcon({
  filled = false,
}: {
  readonly filled?: boolean;
}): ReactNode {
  return (
    <svg
      className="ui-icon-svg"
      data-ui-icon={filled ? "pin-filled" : "pin"}
      viewBox="0 0 16 16"
      width="16"
      height="16"
      fill="currentColor"
      aria-hidden="true"
      focusable="false"
    >
      <path
        d={
          filled
            ? "M9.828.722a.5.5 0 0 1 .354.146l4.95 4.95a.5.5 0 0 1 0 .707c-.48.48-1.072.588-1.503.588-.177 0-.335-.018-.46-.039l-3.134 3.134a6 6 0 0 1 .16 1.013c.046.702-.032 1.687-.72 2.375a.5.5 0 0 1-.707 0l-2.829-2.828-3.182 3.182c-.195.195-1.219.902-1.414.707s.512-1.22.707-1.414l3.182-3.182-2.828-2.829a.5.5 0 0 1 0-.707c.688-.688 1.673-.767 2.375-.72a6 6 0 0 1 1.013.16l3.134-3.133a3 3 0 0 1-.04-.461c0-.43.108-1.022.589-1.503a.5.5 0 0 1 .353-.146"
            : "M9.828.722a.5.5 0 0 1 .354.146l4.95 4.95a.5.5 0 0 1 0 .707c-.48.48-1.072.588-1.503.588-.177 0-.335-.018-.46-.039l-3.134 3.134a6 6 0 0 1 .16 1.013c.046.702-.032 1.687-.72 2.375a.5.5 0 0 1-.707 0l-2.829-2.828-3.182 3.182c-.195.195-1.219.902-1.414.707s.512-1.22.707-1.414l3.182-3.182-2.828-2.829a.5.5 0 0 1 0-.707c.688-.688 1.673-.767 2.375-.72a6 6 0 0 1 1.013.16l3.134-3.133a3 3 0 0 1-.04-.461c0-.43.108-1.022.589-1.503a.5.5 0 0 1 .353-.146m.122 2.112v-.002zm0-.002v.002a.5.5 0 0 1-.122.51L6.293 6.878a.5.5 0 0 1-.511.12H5.78l-.014-.004a5 5 0 0 0-.288-.076 5 5 0 0 0-.765-.116c-.422-.028-.836.008-1.175.15l5.51 5.509c.141-.34.177-.753.149-1.175a5 5 0 0 0-.192-1.054l-.004-.013v-.001a.5.5 0 0 1 .12-.512l3.536-3.535a.5.5 0 0 1 .532-.115l.096.022c.087.017.208.034.344.034q.172.002.343-.04L9.927 2.028q-.042.172-.04.343a1.8 1.8 0 0 0 .062.46z"
        }
      />
    </svg>
  );
}

export function PencilIcon(): ReactNode {
  return (
    <svg className="ui-icon-svg" data-ui-icon="pencil" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
      <path d="m3.1 11.9-.5 2 2-.5 7.9-7.9-1.5-1.5-7.9 7.9Z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
      <path d="m9.9 5.1 1.5 1.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

export function FolderArrowIcon(): ReactNode {
  return (
    <svg className="ui-icon-svg" data-ui-icon="folder-arrow" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
      <path d="M1.8 5.2V4.5c0-.8.6-1.4 1.4-1.4h2.5l1.2 1.3h5.9c.8 0 1.4.6 1.4 1.4v1.1M2.2 6.9h11.5l-1 5.8H3.2l-1-5.8Z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M9.5 9.8h3.3m-1.2-1.2 1.2 1.2-1.2 1.2" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function BranchIcon(): ReactNode {
  return (
    <svg className="ui-icon-svg" data-ui-icon="branch" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
      <circle cx="4" cy="3.2" r="1.5" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <circle cx="4" cy="12.8" r="1.5" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <circle cx="12" cy="5.2" r="1.5" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <path d="M4 4.7v6.6M5.5 9.2h1.1A5.4 5.4 0 0 0 12 6.7" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

export function GroupIcon(): ReactNode {
  return (
    <svg className="ui-icon-svg" data-ui-icon="group" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
      <path d="M1.8 5.1V4.4C1.8 3.6 2.4 3 3.2 3h2.5l1.2 1.3h5.9c.8 0 1.4.6 1.4 1.4v6.1c0 .8-.6 1.4-1.4 1.4H3.2c-.8 0-1.4-.6-1.4-1.4V5.1Z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
      <path d="M6 8h4M8 6v4" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

/** Compact directional marks used by the session ordering actions. */
export function MoveUpIcon(): ReactNode {
  return (
    <svg className="ui-icon-svg" data-ui-icon="move-up" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
      <path
        d="M8 13V3m0 0L4.5 6.5M8 3l3.5 3.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function MoveDownIcon(): ReactNode {
  return (
    <svg className="ui-icon-svg" data-ui-icon="move-down" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
      <path
        d="M8 3v10m0 0 3.5-3.5M8 13 4.5 9.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function ArchiveIcon(): ReactNode {
  return (
    <svg className="ui-icon-svg" data-ui-icon="archive" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
      <path d="M2.2 4.2h11.6v8.5c0 .7-.5 1.2-1.2 1.2H3.4c-.7 0-1.2-.5-1.2-1.2V4.2Zm-.5-2h12.6v2H1.7v-2Z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
      <path d="M6 7.1h4" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

export function TrashIcon(): ReactNode {
  return (
    <svg className="ui-icon-svg" data-ui-icon="trash" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
      <path d="M3.5 4.2h9M6.2 2.2h3.6l.6 2H5.6l.6-2Zm-1.5 2 .6 9.5h5.4l.6-9.5M6.8 6.8v4.4M9.2 6.8v4.4" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function ContextIcon(): ReactNode {
  return (
    <svg className="ui-icon-svg" data-ui-icon="context" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
      <circle cx="4" cy="4" r="1.5" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <circle cx="12" cy="4" r="1.5" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <circle cx="8" cy="12" r="1.5" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <path d="m5.3 4.8 1.9 5.8m3.5-5.8-1.9 5.8M5.5 4h5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

export function CopyIcon(): ReactNode {
  return (
    <svg className="ui-icon-svg" data-ui-icon="copy" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
      <rect x="5.2" y="4.8" width="8" height="8" rx="1.6" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <path d="M10.8 4.8V4c0-1-.8-1.8-1.8-1.8H4c-1 0-1.8.8-1.8 1.8v5c0 1 .8 1.8 1.8 1.8h1.2" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}
