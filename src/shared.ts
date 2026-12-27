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
  /** 0 when there is no picture. */
  pictureBytes: number;
  /** Starred recordings are never deleted automatically. */
  starred: boolean;
  /** 1 (blurry) to 5 (like real life), or null if you didn't say. */
  vividness: number | null;
  lucid: boolean;
  /** Made up, to try the app with. */
  example: boolean;
  /** Others may read it, as long as the account is public. */
  public: boolean;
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

/** Your account, as the app shows it. */
export interface Profile {
  account: number;
  /** Whether others may read the dreams that you share. */
  public: boolean;
  name: string;
  /** Null until one is chosen. A public account needs one. */
  username: string | null;
  /** How many people follow you. Nobody gets to know who. */
  followers: number;
  /** One of the animals, or a photo as base64 text. */
  picture: string;
  /** Null until there is a password. */
  email: string | null;
  /** Changing how you log in takes your current password. */
  needsPassword: boolean;
  passkeys: Passkey[];
}

/** The pictures to choose from: public/animal-<name>.svg. */
export const ANIMALS = ["owl", "cat", "fox", "rabbit", "bear", "panda", "koala", "penguin", "dog", "sheep", "hedgehog", "frog"];
export const MAX_NAME = 40;
export const tidyUsername = (text: string) => text.trim().replace(/^@/, "").toLowerCase();
export const isUsername = (text: string) => /^[a-z0-9_]{3,20}$/.test(text);
/** Of a photo as base64 text. The app makes photos small, about a third of this. */
export const MAX_PHOTO = 150_000;

/** What was tapped right after recording. */
export interface Answers {
  labels: Label[];
  lucid: boolean;
}

/** A dream as the patterns need it. */
export interface PatternDream {
  id: string;
  recordedAt: number;
  title: string | null;
  hasText: boolean;
  lucid: boolean;
  vividness: number | null;
  labels: Label[];
}

export interface Recap {
  /** For example "2026-12", in the phone's time zone. */
  month: string;
  text: string;
  /** Empty if the AI didn't name one. */
  strangestId: string;
  why: string;
  /** How many dreams it is about. */
  dreams: number;
  /** Written after the month was over. */
  complete: boolean;
}

/** What the server sends for the patterns: every label once, and per dream only the labels' numbers. */
export interface PatternData {
  /** When the very first dream was recorded, which can be earlier than the dreams below. */
  firstAt: number | null;
  dreams: (Omit<PatternDream, "labels"> & { labels: number[] })[];
  labels: (Label & { id: number })[];
  recaps: Recap[];
}

/** A recap needs a few dreams to be about something. */
export const MIN_RECAP_DREAMS = 3;

/** A dream that is about the same thing as another one. */
export interface SimilarDream {
  id: string;
  recordedAt: number;
  title: string | null;
}

/** Somebody with a public account. */
export interface Person {
  account: number;
  name: string;
  /** Null for accounts that went public before there were usernames. */
  username: string | null;
  /** One of the animals, or "photo". */
  picture: string;
  /** Whether you follow this person. */
  following: boolean;
}

/** What others see of a dream. Never the recording. */
export interface PublicDream extends Pick<Dream, "id" | "recordedAt" | "title" | "labels" | "lucid" | "pictureBytes"> {
  transcript: string;
  person: Person;
}

export interface StorageInfo {
  dreams: number;
  recordings: number;
  recordingBytes: number;
  pictures: number;
  pictureBytes: number;
  /** For recordings and pictures together. */
  recordingLimit: number;
  textBytes: number;
  /** How many of the dreams are made up. */
  examples: number;
  keepRecordings: boolean;
  /** False while the storage that everybody shares is full. Then new recordings only stay until their text is there. */
  roomLeft: boolean;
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

export const tidyEmail = (email: string) => email.trim().toLowerCase();
export const isEmail = (email: string) => email.length <= 254 && /^[^\s@]+@[^\s@]+$/.test(email.trim());
