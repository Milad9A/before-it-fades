import type { StorageInfo } from "../shared";
import { forgetAccount } from "./account";
import { forgetLabels } from "./answers";
import * as api from "./api";
import { buildBook } from "./book";
import { $, confirmTap, formatSize, messageOf } from "./dom";
import { buildExport } from "./export";
import { makerButton } from "./files";
import { showFriends } from "./friends";
import { clearJournal } from "./journal";
import { clearPatterns } from "./patterns";
import { forgetProfile, refreshProfile } from "./profile";
import { showReminder, turnOffReminder } from "./reminder";
import { eraseEverything } from "./sync";
import { onShow, show } from "./views";

const status = $("settings-status");
const makers = [
  makerButton($("export"), "Save the file", status, buildExport),
  makerButton($("make-book"), "Save the PDF", status, buildBook),
];

$("close-settings").addEventListener("click", () => show("journal"));

$("logout").addEventListener("click", async () => {
  try {
    await turnOffReminder().catch(() => {});
    await api.logout();
    startAgain();
  } catch (error) {
    status.textContent = messageOf(error);
  }
});

const leaveButton = $<HTMLButtonElement>("delete-account");
leaveButton.onclick = () =>
  confirmTap(leaveButton, "Tap again: account and dreams are gone for good", async () => {
    try {
      await turnOffReminder().catch(() => {});
      await eraseEverything(api.deleteAccount);
      startAgain();
    } catch (error) {
      $("leave-status").textContent = `That didn’t work: ${messageOf(error)}`;
    }
  });

/** Nobody is logged in any more. */
function startAgain(): void {
  forgetAccount();
  forgetProfile();
  forgetLabels();
  location.reload();
}

// ---- Storage ----

const keepSwitch = $<HTMLButtonElement>("keep-recordings");
const deleteButton = $<HTMLButtonElement>("delete-everything");

function showStorage(storage: StorageInfo): void {
  const { dreams, recordings, recordingBytes, pictures, pictureBytes, recordingLimit, textBytes, keepRecordings } = storage;
  const count = (number: number, one: string) => `${number} ${one}${number === 1 ? "" : "s"}`;
  $("storage-used").textContent =
    `${count(recordings, "recording")}${pictures ? ` and ${count(pictures, "picture")}` : ""}: ` +
    `${formatSize(recordingBytes + pictureBytes)} of ${formatSize(recordingLimit)}. ` +
    `Text of ${count(dreams, "dream")}: ${formatSize(textBytes)}.`;
  const bar = $<HTMLProgressElement>("storage-bar");
  bar.max = recordingLimit;
  bar.value = recordingBytes + pictureBytes;
  showExamples(storage.examples);
  keepSwitch.disabled = false;
  keepSwitch.setAttribute("aria-checked", String(keepRecordings));
  $("keep-note").textContent = !storage.roomLeft
    ? "The storage that everybody shares is full at the moment: a new recording is deleted once its text is ready. The text stays."
    : keepRecordings
      ? "When the storage is nearly full, the oldest recordings go first. Starred ones and all texts stay."
      : "A new recording is deleted once its text is ready, unless you star it. The ones you already have stay.";
}

const examplesButton = $<HTMLButtonElement>("examples");

function showExamples(examples: number): void {
  examplesButton.disabled = false;
  examplesButton.textContent = examples ? "Remove the example dreams" : "Add example dreams";
  examplesButton.onclick = () => void changeExamples(examples > 0);
  $("examples-note").textContent = examples
    ? `${examples} of your dreams are made up and marked as examples. Your own dreams stay when you remove them.`
    : "About 50 made-up dreams from the last months, to try out Patterns. You can remove them again, and your own dreams stay.";
}

async function changeExamples(remove: boolean): Promise<void> {
  examplesButton.disabled = true;
  examplesButton.textContent = "One moment…";
  try {
    showStorage(await (remove ? api.removeExamples() : api.addExamples()));
    clearJournal();
    clearPatterns();
    status.textContent = remove ? "The example dreams are gone." : "Done. Have a look at Patterns.";
  } catch (error) {
    showExamples(remove ? 1 : 0);
    status.textContent = `That didn’t work: ${messageOf(error)}`;
  }
}

async function changeStorage(work: () => Promise<StorageInfo>): Promise<void> {
  try {
    showStorage(await work());
  } catch (error) {
    $("storage-used").textContent = messageOf(error);
  }
}

keepSwitch.addEventListener("click", () => {
  keepSwitch.disabled = true;
  void changeStorage(() => api.setKeepRecordings(keepSwitch.getAttribute("aria-checked") !== "true"));
});

deleteButton.onclick = () =>
  confirmTap(deleteButton, "Tap again: every dream is gone for good", async () => {
    try {
      await eraseEverything();
      clearJournal();
      clearPatterns();
      status.textContent = "Everything is deleted.";
      for (const maker of makers) maker.reset();
      await changeStorage(api.readStorage);
    } catch (error) {
      status.textContent = `That didn’t work: ${messageOf(error)}`;
    }
  });

onShow("settings", () => {
  void changeStorage(api.readStorage);
  void refreshProfile().then(showFriends);
  showReminder();
  if (makers.some((maker) => maker.isBusy())) return;
  for (const maker of makers) maker.reset();
  status.textContent = "";
});
