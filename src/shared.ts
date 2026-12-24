// Types and limits that the app and the server share.

/** Raw audio bytes per part. A multiple of 3, so the base64 parts join up without padding. */
export const PART_BYTES = 900_000;

export type DreamStatus = "uploading" | "saved" | "transcribing" | "transcribed" | "failed";

export interface Dream {
  id: string;
  recordedAt: number;
  durationMs: number;
  status: DreamStatus;
  transcript: string | null;
  error: string | null;
  audioType: string;
  audioBytes: number;
  audioParts: number;
  /** The server suggests that the app asks for the transcript again. */
  retry: boolean;
}

export interface RecordingInfo {
  recordedAt: number;
  durationMs: number;
  audioType: string;
  audioBytes: number;
}

export const partCount = (bytes: number) => Math.ceil(bytes / PART_BYTES);
