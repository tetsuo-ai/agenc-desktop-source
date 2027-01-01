export type Page = "main" | "plugins" | "routines" | "market" | "messages" | "settings";
const KEY = "agenc-desktop:view";

export function initialPage(): Page {
  try {
    const page = window.localStorage.getItem(KEY);
    if (page === "market" || page === "routines" || page === "plugins") return page;
  } catch { /* Start in the usual chat. */ }
  return "main";
}

export function rememberPage(page: Page): void {
  try {
    if (page === "market" || page === "routines" || page === "plugins") window.localStorage.setItem(KEY, page);
    else window.localStorage.removeItem(KEY);
  } catch { /* Navigation still works. */ }
}
