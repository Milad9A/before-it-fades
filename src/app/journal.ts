import type { Dream, Label } from "../shared";
import { knownLabels, rememberLabels } from "./answers";
import * as api from "./api";
import { $, button, element, formatDate, formatDuration, messageOf } from "./dom";
import { openDream, updateOpenDream } from "./dream";
import { listWaiting, type WaitingRecording } from "./sync";
import { currentView, onShow, show } from "./views";

const POLL_MS = 4000;

let dreams: Dream[] = [];
let waiting: WaitingRecording[] = [];
let words = "";
let filter: Label | undefined;
let request = 0;
let poll: number | undefined;
/** When this phone last asked the server to carry on with a dream. */
const asked = new Map<string, number>();
const ASK_AGAIN_MS = 60_000;

const searchInput = $<HTMLInputElement>("search");

/** The server is still working on this dream, or about to. */
export const isWorking = ({ status, transcript, error, retry }: Dream) =>
  status === "saved" || status === "transcribing" || status === "tagging" ||
  (status === "transcribed" && !!transcript && !error && !retry);

export function headline(dream: Dream): string {
  if (dream.title) return dream.title;
  if (dream.status === "saved" || dream.status === "transcribing") return "Writing it down…";
  if (dream.status === "failed") return "Not transcribed yet";
  if (dream.status === "transcribed" && !dream.transcript) return "No words recognised";
  return isWorking(dream) ? "Finding a title…" : "Untitled dream";
}

export const chipFor = (label: Label) => button(label.name, `chip small ${label.kind}`, () => filterBy(label));

export function filterBy(label: Label | undefined): void {
  // Coming from another page, an old search would hide most of what this should show.
  if (currentView() !== "journal") words = searchInput.value = "";
  filter = label;
  dreams = [];
  render();
  show("journal");
  scrollTo(0, 0);
}

/** Shows a changed dream, or removes a deleted one, without waiting for the server. */
export function replaceDream(id: string, dream?: Dream): void {
  dreams = dream ? dreams.map((old) => (old.id === id ? dream : old)) : dreams.filter((old) => old.id !== id);
  if (dream) updateOpenDream(dream);
  render();
}

/** After everything has been deleted. */
export function clearJournal(): void {
  dreams = [];
  filter = undefined;
  words = searchInput.value = "";
  render();
}

export async function refreshJournal(): Promise<void> {
  const number = ++request;
  clearTimeout(poll);
  waiting = await listWaiting();
  render();
  if (!dreams.length) $("journal-status").textContent = "Loading…";
  try {
    const page = await api.listDreams({ words, label: filter });
    if (number !== request) return; // a newer search is on its way
    const oldest = page.dreams.at(-1)?.recordedAt ?? 0;
    const older = page.more ? dreams.filter((dream) => dream.recordedAt < oldest) : [];
    dreams = [...page.dreams, ...older];
    if (older.length === 0) $("older").hidden = !page.more;
    $("journal-status").textContent = dreams.length ? "" : words || filter ? "Nothing found." : waiting.length ? "" : "No dreams yet.";
  } catch (error) {
    if (number !== request) return;
    if (error instanceof api.ApiError && error.status === 401) {
      if (currentView() === "journal") show("login"); // never in the middle of an edit
      return;
    }
    $("journal-status").textContent = `${messageOf(error)} Showing what’s on this phone.`;
  }
  render();
  for (const dream of dreams) updateOpenDream(dream);
  void refreshLabels();

  if (dreams.some(isWorking) && !document.hidden) poll = window.setTimeout(pollJournal, POLL_MS);
  for (const { id } of dreams.filter(shouldAsk)) await carryOn(id);
}

const shouldAsk = ({ id, retry }: Dream) => retry && Date.now() - (asked.get(id) ?? 0) > ASK_AGAIN_MS;

function pollJournal(): void {
  if (currentView() === "journal" || currentView() === "dream") void refreshJournal();
}

/** Asks the server for whatever is still missing: the text, or the title and tags. */
export async function carryOn(id: string, dream = dreams.find((dream) => dream.id === id)): Promise<void> {
  asked.set(id, Date.now());
  if (!dream) return;
  replaceDream(id, { ...dream, status: dream.transcript ? "tagging" : "transcribing", error: null, retry: false });
  try {
    replaceDream(id, await api.processDream(id));
    void refreshLabels();
  } catch (error) {
    replaceDream(id, { ...dream, retry: false, error: messageOf(error) });
  }
}

async function refreshLabels(): Promise<void> {
  await api.listLabels().then(rememberLabels, () => {});
  renderFilters();
}

// ---- Searching ----

let typing: number | undefined;
searchInput.addEventListener("input", () => {
  clearTimeout(typing);
  typing = window.setTimeout(() => {
    words = searchInput.value.trim();
    dreams = [];
    void refreshJournal();
  }, 250);
});
searchInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter") searchInput.blur(); // puts the keyboard away
});

$("older").addEventListener("click", async () => {
  const number = request;
  try {
    const page = await api.listDreams({ words, label: filter }, dreams.at(-1)?.recordedAt);
    if (number !== request) return;
    dreams.push(...page.dreams);
    $("older").hidden = !page.more;
    render();
  } catch (error) {
    $("journal-status").textContent = messageOf(error);
  }
});

let drawnFilters = "";
let drawnList = "";

// The lists are only redrawn when something changed. Otherwise a tap could land on a button that was just replaced.

function renderFilters(): void {
  const labels = knownLabels().slice(0, 15);
  const state = JSON.stringify([filter, labels]);
  if (state === drawnFilters) return;
  drawnFilters = state;
  if (filter) {
    const active = button(`${filter.name}  ✕`, "chip small", () => filterBy(undefined));
    active.setAttribute("aria-label", `Stop filtering by ${filter.name}`);
    active.setAttribute("aria-pressed", "true");
    $("filters").replaceChildren(active);
  } else {
    $("filters").replaceChildren(...labels.map(chipFor));
  }
}

// ---- The list ----

function render(): void {
  renderFilters();
  const searching = words !== "" || filter !== undefined;
  const state = JSON.stringify([searching, waiting, dreams]);
  if (state === drawnList) return;
  drawnList = state;
  $("dreams").replaceChildren(...(searching ? [] : waiting.map(renderWaiting)), ...dreams.map(renderDream));
}

function renderWaiting(item: WaitingRecording): HTMLElement {
  return element("li", "dream", "", [
    element("p", "when", `${formatDate(item.recordedAt)} · ${formatDuration(item.durationMs)}`),
    element("p", "note", "On this phone, waiting to upload."),
  ]);
}

function renderDream(dream: Dream): HTMLElement {
  const open = button("", "open", () => openDream(dream));
  const when = [formatDate(dream.recordedAt), dream.example && "Example", dream.lucid && "Lucid", dream.starred && "★"].filter(Boolean).join(" · ");
  open.append(element("span", "when", when), element("span", "headline", headline(dream)));
  if (dream.transcript) open.append(element("span", "snippet", dream.transcript));
  const card = element("li", "dream", "", [open]);
  if (dream.labels.length) card.append(element("div", "chips", "", dream.labels.map(chipFor)));
  return card;
}

onShow("journal", () => void refreshJournal());
$("open-settings").addEventListener("click", () => show("settings"));
