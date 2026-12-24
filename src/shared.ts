// Types, limits and choices that the app and the server share.

/** Raw audio bytes per part. A multiple of 3, so the base64 parts join up without padding. */
export const PART_BYTES = 900_000;

/** saved → transcribing → transcribed → tagging → tagged. A failed transcription ends in "failed". */
export type DreamStatus = "uploading" | "saved" | "transcribing" | "transcribed" | "tagging" | "tagged" | "failed";

export const LABEL_KINDS = ["person", "place", "feeling", "theme", "object", "event"] as const;
export type LabelKind = (typeof LABEL_KINDS)[number];

export interface Label {
  kind: LabelKind;
  name: string;
}

export interface Dream {
  id: string;
  recordedAt: number;
  durationMs: number;
  status: DreamStatus;
  title: string | null;
  transcript: string | null;
  labels: Label[];
  error: string | null;
  audioType: string;
  audioBytes: number;
  /** 0 when the recording has been deleted. */
  audioParts: number;
  /** Starred recordings are never deleted automatically. */
  starred: boolean;
  /** 1 (blurry) to 5 (like real life), or null if you didn't say. */
  vividness: number | null;
  lucid: boolean;
  /** The server suggests that the app asks it to carry on with this dream. */
  retry: boolean;
}

/** Only what was changed, so that saving never undoes what the AI added in the meantime. */
export interface DreamEdit {
  title?: string;
  transcript?: string;
  vividness?: number | null;
  lucid?: boolean;
  addLabels?: Label[];
  removeLabels?: Label[];
}

export interface Passkey {
  id: string;
  createdAt: number;
  /** The one that this device is logged in with. */
  current: boolean;
}

/** What was tapped right after recording. */
export interface Answers {
  labels: Label[];
  lucid: boolean;
}

export interface StorageInfo {
  dreams: number;
  recordings: number;
  recordingBytes: number;
  recordingLimit: number;
  textBytes: number;
  keepRecordings: boolean;
}

export interface RecordingInfo {
  recordedAt: number;
  durationMs: number;
  audioType: string;
  audioBytes: number;
}

export const FEELINGS = ["Happy", "Calm", "Excited", "Scared", "Anxious", "Sad", "Angry", "Confused"];
export const WEIRD_THEMES = [
  "Recurring", "Flying", "Falling", "Being chased", "Being late", "Getting lost", "Can’t move", "Shapeshifting",
];

export const MAX_VIVIDNESS = 5;
export const MAX_TITLE = 100;
export const MAX_LABEL = 40;
export const MAX_LABELS = 40;
export const MAX_TRANSCRIPT = 100_000;

export const partCount = (bytes: number) => Math.ceil(bytes / PART_BYTES);

/** "  my   mother " → "My mother", so the same name always looks the same. */
export function tidyLabel(name: string): string {
  const tidy = name.replace(/\s+/g, " ").trim();
  const [first = ""] = tidy;
  return (first.toLocaleUpperCase() + tidy.slice(first.length)).slice(0, MAX_LABEL).trim();
}

export const labelKey = ({ kind, name }: Label) => `${kind}:${name.toLocaleLowerCase()}`;
