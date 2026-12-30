import type { IpcRenderer } from "electron";
import type { ListingView } from "../shared/messageListing.js";

type Click = {
  isTrusted: boolean;
  target: { closest?(selector: string): { disabled: boolean; dataset: { listing?: string } } | null } | null;
};
type Page = {
  hidden: boolean;
  documentElement: { clientHeight: number };
  querySelector(selector: string): { getBoundingClientRect(): { top: number; bottom: number } } | null;
  addEventListener(type: string, handler: (event: Click) => void, capture: boolean): void;
  removeEventListener(type: string, handler: (event: Click) => void, capture: boolean): void;
};

// The shell can subscribe and display the result. It gets no method for
// publishing, and a synthetic click cannot use a button it just displayed.
export function watchMessagesListing(ipc: IpcRenderer, receive: (view: ListingView) => void) {
  const { document } = globalThis as unknown as { document: Page };
  const channel = "agenc:messagesListing";
  let request = 0;
  let busy = false;
  let retry: NodeJS.Timeout | undefined;
  // Only Settings waits for Market to start. An open write has its own
  // bounded readback in the main process, even after this row goes away.
  function checkVisible() {
    const row = document.querySelector('[data-setting="messages.listing"]')?.getBoundingClientRect();
    if (!document.hidden && row && row.bottom > 0 && row.top < document.documentElement.clientHeight) void ask();
    else retry = setTimeout(checkVisible, 10_000);
  }
  function show(view: ListingView) {
    busy = !!view.busy;
    clearTimeout(retry);
    if (!busy && view.waitingForMarket) retry = setTimeout(checkVisible, 10_000);
    receive(view);
  }
  async function ask(key?: string) {
    if (busy) return;
    clearTimeout(retry);
    const turn = ++request;
    const view = await (key ? ipc.invoke(channel, key) : ipc.invoke(channel))
      .catch(() => ({ pages: [], notice: "Could not check the marketplace. Try again." }));
    if (turn === request) show(view);
  }
  const update = (_event: unknown, view: ListingView) => {
    if (!view.busy) request++;
    show(view);
  };
  function click(event: Click) {
    if (!event.isTrusted) return;
    const button = event.target?.closest?.(
      '[data-setting="messages.listing"] button[data-listing]');
    if (button && !button.disabled) void ask(button.dataset.listing);
  }
  ipc.on(channel, update);
  document.addEventListener("click", click, true);
  void ask();
  return () => {
    request++;
    clearTimeout(retry);
    document.removeEventListener("click", click, true);
    ipc.removeListener(channel, update);
  };
}
