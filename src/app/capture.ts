import { login } from "./api";
import { describeLoginError, enter } from "./login";
import { $, formatDuration } from "./dom";
import { refreshJournal } from "./journal";
import { ask } from "./prompts";
import { Recording, type FinishedRecording } from "./recorder";
import { keepInMemory, listWaiting, mustStayOpen, sync, type SyncProblem } from "./sync";
import { currentView, isKnown, show } from "./views";

const RETRY_MS = 10_000;

let recording: Recording | undefined;
let starting = false;
let timer: number | undefined;
let retryTimer: number | undefined;

const recordButton = $<HTMLButtonElement>("record");
const actionButton = $<HTMLButtonElement>("capture-action");

/** True while a dream could be lost if the page went away. */
export const isBusy = () => recording !== undefined || starting || mustStayOpen();

function report(title: string, status = "", action?: { label: string; run: () => void }): void {
  $("capture-title").textContent = title;
  $("capture-status").textContent = status;
  actionButton.hidden = !action;
  actionButton.textContent = action?.label ?? "";
  actionButton.onclick = action?.run ?? null;
}

recordButton.addEventListener("click", () => {
  if (recording) recording.stop();
  else if (!starting) void record();
});

async function record(): Promise<void> {
  starting = true;
  report("Starting…");
  try {
    recording = await Recording.start((paused) =>
      report(formatElapsed(), paused ? "The iPhone paused the microphone." : ""),
    );
  } catch (error) {
    const denied = (error as Error).name === "NotAllowedError";
    const reason = denied ? "The microphone isn’t allowed." : "The microphone didn’t start.";
    report("Tap and talk", `${reason} Tap to try again.`);
    return;
  } finally {
    starting = false;
  }
  void navigator.storage?.persist?.().catch(() => false);
  setRecording(true);
  const finished = await recording.finished;
  recording = undefined;
  setRecording(false);
  await saveFinished(finished);
}

const formatElapsed = () => formatDuration(Date.now() - (recording?.recordedAt ?? Date.now()));

function setRecording(active: boolean): void {
  document.body.classList.toggle("recording", active);
  recordButton.setAttribute("aria-label", active ? "Stop and save" : "Record");
  clearInterval(timer);
  if (!active) return;
  report(formatElapsed());
  timer = window.setInterval(() => ($("capture-title").textContent = formatElapsed()), 500);
}

async function saveFinished(finished: FinishedRecording): Promise<void> {
  if (finished.audio.size === 0) return report("Tap and talk", "Nothing was recorded. Please try again.");
  if (!finished.stored) keepInMemory(finished);

  // The dream is saved while the questions are on the screen; it doesn't wait for the answers.
  report("Saving…");
  $("prompts-status").textContent = "Saving your dream…";
  const answered = ask(finished.id);
  void syncAndReport(true);
  await answered;
  show("capture");
  report("Saving…");
  await syncAndReport(true);
}

/** Uploads what is waiting, and says how that went unless a new recording has started. */
export async function syncAndReport(justRecorded = false): Promise<void> {
  const problem = await sync();
  const waiting = await listWaiting();
  // Phones don't always say when the connection is back, so keep trying while the app is open.
  clearTimeout(retryTimer);
  if (problem && problem !== "login") retryTimer = window.setTimeout(syncIfIdle, RETRY_MS);
  if (currentView() === "journal" || currentView() === "dream") void refreshJournal();
  if (recording || starting) return;
  if (waiting.length === 0) $("prompts-status").textContent = "Your dream is saved.";
  if (!problem && waiting.length === 0) return report(justRecorded ? "Saved" : "Tap and talk");

  const count = waiting.length === 1 ? "One dream is" : `${waiting.length} dreams are`;
  const place = mustStayOpen()
    ? "Keep the app open: the phone couldn’t store this dream."
    : waiting.length === 0
      ? "Your answers are safe on this phone."
      : `${count} safe on this phone.`;
  if (waiting.length > 0) $("prompts-status").textContent = place;
  report("Tap and talk", `${place} ${explain(problem)}`, retryAction(problem));
}

export function syncIfIdle(): void {
  if (!document.hidden && isKnown() && !recording && !starting) void syncAndReport();
}

function explain(problem?: SyncProblem): string {
  if (problem === "offline") return "It uploads when you’re back online.";
  if (problem === "login") return "Log in to upload.";
  if (problem === "full") return "The storage is full: delete a few recordings, or remove a few stars.";
  return "The upload didn’t work yet.";
}

function retryAction(problem?: SyncProblem): { label: string; run: () => void } {
  if (problem !== "login") return { label: "Try again", run: () => (report("Saving…"), void syncAndReport(true)) };
  return {
    label: "Log in with Face ID",
    run: async () => {
      actionButton.disabled = true;
      try {
        await enter(login);
      } catch (error) {
        $("capture-status").textContent = describeLoginError(error);
      } finally {
        actionButton.disabled = false;
      }
    },
  };
}
