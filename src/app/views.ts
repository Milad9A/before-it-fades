import { $ } from "./dom";

const VIEWS = ["login", "capture", "prompts", "journal", "dream", "settings"] as const;
export type View = (typeof VIEWS)[number];

const KNOWN = "has-logged-in";
/** This phone has logged in before, so recording works without waiting for the server. */
export const isKnown = () => localStorage.getItem(KNOWN) !== null;
export const setKnown = (known: boolean) =>
  known ? localStorage.setItem(KNOWN, "1") : localStorage.removeItem(KNOWN);

let current: View | undefined;
let journalScroll = 0;
const listeners = new Map<View, () => void>();

export const currentView = () => current;
export const onShow = (view: View, run: () => void) => listeners.set(view, run);

export function show(next: View): void {
  const changed = next !== current;
  if (changed && current === "journal") journalScroll = scrollY;
  current = next;
  for (const view of VIEWS) $(view).hidden = view !== next;
  // Recording keeps working on this phone even when the login has run out.
  $("nav").hidden = !(next === "capture" || next === "journal" || (next === "login" && isKnown()));
  for (const tab of $("nav").querySelectorAll("button")) {
    if (tab.dataset.view === next) tab.setAttribute("aria-current", "page");
    else tab.removeAttribute("aria-current");
  }
  if (changed) scrollTo(0, next === "journal" ? journalScroll : 0);
  listeners.get(next)?.();
}

$("nav").addEventListener("click", (event) => {
  const next = (event.target as HTMLElement).dataset.view;
  if (next === "capture" || next === "journal") show(next);
});
