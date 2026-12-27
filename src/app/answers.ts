import type { Answers, Label } from "../shared";
import { currentAccount, isOwn, type Owned } from "./account";

// What was tapped after a recording. Every tap is kept on the phone at once,
// so nothing is lost if you fall asleep in the middle, or without a connection.

const PREFIX = "answers:";

/** The dream whose questions are on the screen. Its answers are sent once they are finished. */
let asking: string | undefined;
export const setAsking = (id: string | undefined) => (asking = id);

export function keepAnswers(id: string, answers: Answers): void {
  if (!answers.labels.length && !answers.lucid) return removeAnswers(id);
  const kept: Answers & Owned = { ...answers, account: currentAccount() };
  localStorage.setItem(PREFIX + id, JSON.stringify(kept));
}

export const removeAnswers = (id: string): void => localStorage.removeItem(PREFIX + id);

export const finishedAnswers = () => ownAnswers().filter(([id]) => id !== asking);

/** Not the ones of somebody else who uses this phone. */
function ownAnswers(): [id: string, answers: Answers][] {
  return Object.keys(localStorage)
    .filter((key) => key.startsWith(PREFIX))
    .map((key): [string, Answers & Owned] => {
      const kept = JSON.parse(localStorage.getItem(key)!);
      // An early version kept only the labels.
      return [key.slice(PREFIX.length), Array.isArray(kept) ? { labels: kept, lucid: false } : kept];
    })
    .filter(([, answers]) => isOwn(answers))
    .map(([id, { labels, lucid }]) => [id, { labels, lucid }]);
}

/** Forgets your answers and labels on this phone. */
export function forgetAnswers(): void {
  for (const [id] of ownAnswers()) removeAnswers(id);
  forgetLabels();
}

// The labels already in the journal, remembered so they can be offered without a connection.

const KNOWN_LABELS = "labels";
export const rememberLabels = (labels: Label[]) => localStorage.setItem(KNOWN_LABELS, JSON.stringify(labels));
export const forgetLabels = () => localStorage.removeItem(KNOWN_LABELS);
export const knownLabels = (): Label[] => JSON.parse(localStorage.getItem(KNOWN_LABELS) ?? "[]");
