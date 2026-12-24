import type { Dream } from "../shared";
import * as api from "./api";
import { Recording, type FinishedRecording } from "./recorder";
import { keepInMemory, listWaiting, mustStayOpen, sync, type SyncProblem, type WaitingRecording } from "./sync";

type View = "login" | "capture" | "journal";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const KNOWN = "has-logged-in"; // this phone has logged in before, so recording works without waiting for the server
const MIN_RECORDING_MS = 1000;
const RETRY_MS = 10_000;

// ---- Views ----

let view: View | undefined;

function show(next: View): void {
  view = next;
  for (const name of ["login", "capture", "journal"] as const) $(name).hidden = name !== next;
  // Recording keeps working on this phone even when the login has run out.
  $("nav").hidden = next === "login" && !localStorage.getItem(KNOWN);
  for (const button of $("nav").querySelectorAll("button")) {
    if (button.dataset.view === next) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  }
  if (next === "journal") void refreshJournal();
}

$("nav").addEventListener("click", (event) => {
  const next = (event.target as HTMLElement).dataset.view;
  if (next === "capture" || next === "journal") show(next);
});

// ---- Login ----

function describeLoginError(error: unknown): string {
  if (error instanceof api.ApiError) return error.message;
  const name = (error as { name?: string }).name;
  if (name === "InvalidStateError") return "This phone already has the passkey. Use the login button instead.";
  if (name === "NotAllowedError" || name === "AbortError") return "Cancelled. Tap to try again.";
  return `The passkey didn’t work (${name ?? "unknown error"}).`;
}

async function enter(work: () => Promise<void>, button: HTMLButtonElement, status: HTMLElement): Promise<void> {
  button.disabled = true;
  status.textContent = "";
  try {
    await work();
    localStorage.setItem(KNOWN, "1");
    if (view === "login") show("capture");
    else if (view === "journal") void refreshJournal();
    await syncAndReport();
  } catch (error) {
    status.textContent = describeLoginError(error);
  } finally {
    button.disabled = false;
  }
}

const loginButton = $<HTMLButtonElement>("login-button");
loginButton.addEventListener("click", () => enter(api.login, loginButton, $("login-status")));

$("register-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const input = $<HTMLInputElement>("setup-code");
  const button = $("register-form").querySelector("button")!;
  void enter(
    async () => {
      await api.register(input.value);
      input.value = "";
    },
    button,
    $("login-status"),
  );
});

$("logout").addEventListener("click", async () => {
  try {
    await api.logout();
    localStorage.removeItem(KNOWN);
    location.reload();
  } catch (error) {
    $("journal-status").textContent = (error as Error).message;
  }
});

// ---- Capture ----

let recording: Recording | undefined;
let starting = false;
let timer: number | undefined;
let retryTimer: number | undefined;

const recordButton = $<HTMLButtonElement>("record");
const actionButton = $<HTMLButtonElement>("capture-action");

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
    report("Tap and talk", denied ? "The microphone isn’t allowed. Tap to try again." : "The microphone didn’t start. Tap to try again.");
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

function formatElapsed(): string {
  return formatDuration(Date.now() - (recording?.recordedAt ?? Date.now()));
}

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
  report("Saving…", finished.durationMs < MIN_RECORDING_MS ? "That was very short." : "");
  await syncAndReport(true);
}

/** Uploads what is waiting, and says how that went unless a new recording has started. */
async function syncAndReport(justRecorded = false): Promise<void> {
  const problem = await sync();
  const waiting = await listWaiting();
  // Phones don't always say when the connection is back, so keep trying while the app is open.
  clearTimeout(retryTimer);
  if (waiting.length > 0 && problem !== "login") retryTimer = window.setTimeout(wakeUp, RETRY_MS);
  if (view === "journal") void refreshJournal();
  if (recording || starting) return;
  if (waiting.length === 0) return report(justRecorded ? "Saved" : "Tap and talk");

  const count = waiting.length === 1 ? "One dream is" : `${waiting.length} dreams are`;
  const place = mustStayOpen() ? "Keep the app open: the phone couldn’t store this dream." : `${count} safe on this phone.`;
  report("Tap and talk", `${place} ${explain(problem)}`, retryAction(problem));
}

function explain(problem?: SyncProblem): string {
  if (problem === "offline") return "It uploads when you’re back online.";
  if (problem === "login") return "Log in to upload.";
  return "The upload didn’t work yet.";
}

function retryAction(problem?: SyncProblem): { label: string; run: () => void } {
  if (problem === "login") {
    return { label: "Log in with Face ID", run: () => void enter(api.login, actionButton, $("capture-status")) };
  }
  return { label: "Try again", run: () => (report("Saving…"), void syncAndReport(true)) };
}

// ---- Journal ----

let dreams: Dream[] = [];
let waitingRecordings: WaitingRecording[] = [];
let poll: number | undefined;
const asked = new Set<string>(); // dreams this visit already asked a new transcript for
const players = new Map<string, HTMLAudioElement>();

async function refreshJournal(): Promise<void> {
  clearTimeout(poll);
  waitingRecordings = await listWaiting();
  renderJournal();
  try {
    const page = await api.listDreams();
    const oldest = page.dreams.at(-1)?.recordedAt ?? 0;
    const older = page.more ? dreams.filter((dream) => dream.recordedAt < oldest) : [];
    dreams = [...page.dreams, ...older];
    if (older.length === 0) $("older").hidden = !page.more;
    $("journal-status").textContent = dreams.length + waitingRecordings.length === 0 ? "No dreams yet." : "";
  } catch (error) {
    const loggedOut = error instanceof api.ApiError && error.status === 401;
    if (loggedOut) return show("login");
    $("journal-status").textContent = `${(error as Error).message} Showing what’s on this phone.`;
  }
  renderJournal();

  for (const dream of dreams) {
    if (dream.retry && !asked.has(dream.id)) void retranscribe(dream.id);
  }
  const working = dreams.some((dream) => dream.status === "transcribing" || dream.status === "saved");
  if (working && view === "journal" && !document.hidden) poll = window.setTimeout(refreshJournal, 4000);
}

$("older").addEventListener("click", async () => {
  try {
    const page = await api.listDreams(dreams.at(-1)?.recordedAt);
    dreams.push(...page.dreams);
    $("older").hidden = !page.more;
    renderJournal();
  } catch (error) {
    $("journal-status").textContent = (error as Error).message;
  }
});

async function retranscribe(id: string): Promise<void> {
  asked.add(id);
  const replace = (change: Partial<Dream>) => {
    dreams = dreams.map((dream) => (dream.id === id ? { ...dream, ...change } : dream));
    renderJournal();
  };
  replace({ status: "transcribing", retry: false });
  try {
    replace(await api.transcribe(id));
  } catch (error) {
    replace({ status: "failed", error: (error as Error).message });
  }
}

function element(tag: string, className: string, text = ""): HTMLElement {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

function button(label: string, run: (button: HTMLButtonElement) => void): HTMLButtonElement {
  const node = element("button", "quiet", label) as HTMLButtonElement;
  node.type = "button";
  node.onclick = () => run(node);
  return node;
}

function renderJournal(): void {
  const items = [
    ...waitingRecordings.map((item) => {
      const card = element("li", "dream");
      card.append(
        element("p", "when", `${formatDate(item.recordedAt)} · ${formatDuration(item.durationMs)}`),
        element("p", "note", "On this phone, waiting to upload."),
      );
      return card;
    }),
    ...dreams.map(renderDream),
  ];
  $("dreams").replaceChildren(...items);
}

function renderDream(dream: Dream): HTMLElement {
  const card = element("li", "dream");
  const details = [formatDate(dream.recordedAt), formatDuration(dream.durationMs), formatSize(dream.audioBytes)];
  card.append(element("p", "when", details.join(" · ")));

  const actions = element("div", "actions");
  const player = players.get(dream.id);
  if (!player) actions.append(button("Listen", (node) => void listen(dream, node)));

  if (dream.status === "transcribed" && dream.transcript) card.append(element("p", "transcript", dream.transcript));
  else if (dream.status === "transcribed") card.append(element("p", "note", "No words recognised."));
  else if (dream.status === "failed") card.append(element("p", "note", `Not transcribed yet. ${dream.error ?? ""}`));
  else card.append(element("p", "note", "Writing it down…"));

  if (dream.status === "failed" || (dream.status === "transcribed" && !dream.transcript)) {
    actions.append(button("Try again", () => void retranscribe(dream.id)));
  }
  if (player) card.append(player);
  if (actions.childElementCount) card.append(actions);
  return card;
}

async function listen(dream: Dream, node: HTMLButtonElement): Promise<void> {
  node.disabled = true;
  node.textContent = "Loading…";
  try {
    const player = document.createElement("audio");
    player.controls = true;
    player.src = URL.createObjectURL(await api.downloadAudio(dream));
    players.set(dream.id, player);
    renderJournal();
    await player.play().catch(() => {}); // iOS may want one more tap, on the player itself
  } catch (error) {
    node.disabled = false;
    node.textContent = "Listen";
    $("journal-status").textContent = (error as Error).message;
  }
}

// ---- Formatting ----

function formatDuration(ms: number): string {
  const seconds = Math.round(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function formatSize(bytes: number): string {
  return bytes < 1_000_000 ? `${Math.ceil(bytes / 1000)} KB` : `${(bytes / 1_000_000).toFixed(1)} MB`;
}

function formatDate(time: number): string {
  return new Date(time).toLocaleString(undefined, {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

// ---- Start ----

async function start(): Promise<void> {
  const onIphoneInSafari = (navigator as { standalone?: boolean }).standalone === false && navigator.maxTouchPoints > 0;
  $("install-hint").hidden = !onIphoneInSafari;

  if (localStorage.getItem(KNOWN)) {
    show("capture");
    return syncAndReport();
  }
  try {
    await api.checkSession();
    localStorage.setItem(KNOWN, "1");
    show("capture");
  } catch {
    show("login");
  }
}

function wakeUp(): void {
  if (document.hidden || !localStorage.getItem(KNOWN)) return;
  if (!recording && !starting) void syncAndReport();
  void navigator.serviceWorker?.getRegistration().then((registration) => registration?.update().catch(() => {}));
}
document.addEventListener("visibilitychange", wakeUp);
window.addEventListener("online", wakeUp);

if ("serviceWorker" in navigator) {
  const updating = navigator.serviceWorker.controller !== null;
  void navigator.serviceWorker.register("/sw.js").catch((error) => console.error("Offline support failed", error));
  // A new version is ready: load it, but never while a dream could be lost.
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (updating && !recording && !starting && !mustStayOpen() && view !== "login") location.reload();
  });
}

void start();
