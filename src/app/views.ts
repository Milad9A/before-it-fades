import { isKnown } from "./account";
import { $ } from "./dom";

const VIEWS = [
  "landing", "join", "login", "offer", "privacy", "capture", "prompts", "journal", "patterns", "discover", "public-dream",
  "dream", "settings", "profile", "card",
] as const;
export type View = (typeof VIEWS)[number];
const TABS: View[] = ["capture", "journal", "patterns", "discover"];
/** Coming back to one of these, you are where you left. */
const REMEMBERED: View[] = [...TABS, "landing", "join"];

let current: View | undefined;
const scrolled = new Map<View, number>();
const listeners = new Map<View, () => void>();

export const currentView = () => current;
export const onShow = (view: View, run: () => void) => listeners.set(view, run);

export function show(next: View): void {
  const changed = next !== current;
  if (changed && current) scrolled.set(current, scrollY);
  current = next;
  for (const view of VIEWS) $(view).hidden = view !== next;
  // Recording keeps working on this phone even when the login has run out.
  $("nav").hidden = !(TABS.includes(next) || (next === "login" && isKnown()));
  for (const tab of $("nav").querySelectorAll("button")) {
    if (tab.dataset.view === next) tab.setAttribute("aria-current", "page");
    else tab.removeAttribute("aria-current");
  }
  if (changed) scrollTo(0, REMEMBERED.includes(next) ? (scrolled.get(next) ?? 0) : 0);
  listeners.get(next)?.();
}

$("nav").addEventListener("click", (event) => {
  const next = TABS.find((tab) => tab === (event.target as HTMLElement).dataset.view);
  if (next) show(next);
});
