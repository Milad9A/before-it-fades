// What people see who aren't logged in, and the way between those pages.

import { $ } from "./dom";
import { currentView, show, type View } from "./views";

let before: View = "landing";

for (const node of document.querySelectorAll<HTMLElement>("[data-go]")) {
  node.addEventListener("click", () => {
    const next = node.dataset.go as View;
    if (next === "privacy") before = currentView()!;
    show(next);
  });
}
$("close-privacy").addEventListener("click", () => show(before));
