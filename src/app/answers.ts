import type { Answers, Label } from "../shared";

// What was tapped after a recording. Every tap is kept on the phone at once,
// so nothing is lost if you fall asleep in the middle, or without a connection.

const PREFIX = "answers:";

/** The dream whose questions are on the screen. Its answers are sent once they are finished. */
let asking: string | undefined;
export const setAsking = (id: string | undefined) => (asking = id);

export function keepAnswers(id: string, answers: Answers): void {
  if (answers.labels.length || answers.lucid) localStorage.setItem(PREFIX + id, JSON.stringify(answers));
  else localStorage.removeItem(PREFIX + id);
}

export const removeAnswers = (id: string) => localStorage.removeItem(PREFIX + id);

export function finishedAnswers(): [id: string, answers: Answers][] {
  return allAnswers()
    .filter((key) => key !== PREFIX + asking)
    .map((key) => {
      const answers = JSON.parse(localStorage.getItem(key) ?? "[]");
      // An earlier version kept only the labels.
      return [key.slice(PREFIX.length), Array.isArray(answers) ? { labels: answers, lucid: false } : answers];
    });
}

const allAnswers = () => Object.keys(localStorage).filter((key) => key.startsWith(PREFIX));

/** Forgets every answer and label on this phone. */
export function forgetAnswers(): void {
  for (const key of allAnswers()) localStorage.removeItem(key);
  forgetLabels();
}

// The labels already in the journal, remembered so they can be offered without a connection.

const KNOWN_LABELS = "labels";
export const rememberLabels = (labels: Label[]) => localStorage.setItem(KNOWN_LABELS, JSON.stringify(labels));
export const forgetLabels = () => localStorage.removeItem(KNOWN_LABELS);
export const knownLabels = (): Label[] => JSON.parse(localStorage.getItem(KNOWN_LABELS) ?? "[]");
