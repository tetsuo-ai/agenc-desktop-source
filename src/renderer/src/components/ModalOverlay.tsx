import { useLayoutEffect, useRef, type ComponentPropsWithRef, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { useBrowserSuspension } from "../useBrowserSuspension.js";

/** Keep modal backdrops outside clipped panels and above the native browser. */
export function ModalOverlay(props: ComponentPropsWithRef<"div">): ReactNode {
  useBrowserSuspension(true);
  return createPortal(<div {...props} />, document.body);
}

/** Chromium keeps Tab in the modal and makes the rest of the window inert. */
export function ChatDialog({ label, className, onClose, children }: {
  label: string; className: string; onClose: () => void; children: ReactNode;
}): ReactNode {
  useBrowserSuspension(true);
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const node = dialog.current;
    if (!node) return;
    const opener = document.activeElement;
    node.showModal();
    return () => {
      node.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);
  return createPortal(<dialog ref={dialog} className={className} aria-label={label}
    onCancel={event => { event.preventDefault(); onClose(); }} onClick={onClose}>{children}</dialog>, document.body);
}
