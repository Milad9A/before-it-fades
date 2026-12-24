import type { Label } from "../shared";

// What was tapped after a recording. Every tap is kept on the phone at once,
// so nothing is lost if you fall asleep in the middle, or without a connection.

const PREFIX = "answers:";

/** The dream whose questions are on the screen. Its answers are sent once they are finished. */
let asking: string | undefined;
export const setAsking = (id: string | undefined) => (asking = id);

export function keepAnswers(id: string, labels: Label[]): void {
  if (labels.length) localStorage.setItem(PREFIX + id, JSON.stringify(labels));
  else localStorage.removeItem(PREFIX + id);
}

export const removeAnswers = (id: string) => localStorage.removeItem(PREFIX + id);

export function finishedAnswers(): [id: string, labels: Label[]][] {
  return Object.keys(localStorage)
    .filter((key) => key.startsWith(PREFIX) && key !== PREFIX + asking)
    .map((key) => [key.slice(PREFIX.length), JSON.parse(localStorage.getItem(key) ?? "[]")]);
}

// The labels already in the journal, remembered so they can be offered without a connection.

const KNOWN_LABELS = "labels";
export const rememberLabels = (labels: Label[]) => localStorage.setItem(KNOWN_LABELS, JSON.stringify(labels));
export const knownLabels = (): Label[] => JSON.parse(localStorage.getItem(KNOWN_LABELS) ?? "[]");
