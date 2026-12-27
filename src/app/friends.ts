// Inviting friends. Whoever set up the app also sees how many people use it, and can close it for new ones.

import * as api from "./api";
import { $, messageOf } from "./dom";
import { isOwner } from "./profile";

const note = $("invite-note");
const usualNote = note.textContent!;
const joining = $<HTMLButtonElement>("joining");

$("invite").addEventListener("click", async () => {
  const link = { title: "Before It Fades", text: "A dream journal: wake up, tap once and tell it.", url: location.origin };
  try {
    if (navigator.share) return await navigator.share(link);
    await navigator.clipboard.writeText(link.url);
    note.textContent = "The link is copied. Send it to whoever you like.";
  } catch (error) {
    if ((error as Error).name !== "AbortError") note.textContent = `Send them this link: ${link.url}`;
  }
});

async function showPeople(work: () => ReturnType<typeof api.readPeople>): Promise<void> {
  joining.disabled = true;
  try {
    const { accounts, most, open } = await work();
    joining.setAttribute("aria-checked", String(open));
    $("people-note").textContent =
      `Accounts: ${accounts} of ${most}, yours included. ` +
      (open ? "Anybody with the link can join." : "Nobody new can join. Whoever has an account keeps it.");
    joining.disabled = false;
  } catch (error) {
    $("people-note").textContent = messageOf(error);
  }
}

joining.addEventListener("click", () => showPeople(() => api.setJoining(joining.getAttribute("aria-checked") !== "true")));

/** Settings are open, and it's known whose they are. */
export function showFriends(): void {
  note.textContent = usualNote;
  $("people").hidden = !isOwner();
  if (isOwner()) void showPeople(api.readPeople);
}
