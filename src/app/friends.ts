// Sends friends the link to the app.

import { $ } from "./dom";

const note = $("invite-note");
const usualNote = note.textContent!;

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

export const resetInvite = () => (note.textContent = usualNote);
