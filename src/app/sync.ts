import { partCount, PART_BYTES } from "../shared";
import { finishedAnswers, forgetAnswers, removeAnswers } from "./answers";
import { ApiError, deleteEverything, finishUpload, saveAnswers, startUpload, uploadPart } from "./api";
import { recordingLock, type FinishedRecording } from "./recorder";
import * as store from "./store";

export type SyncProblem = "offline" | "login" | "full" | "server";

export interface WaitingRecording {
  id: string;
  recordedAt: number;
  durationMs: number;
}

/** Recordings that couldn't be written to the phone's storage. They exist only while the app is open. */
const onlyInMemory = new Map<string, FinishedRecording>();

export const keepInMemory = (recording: FinishedRecording) => onlyInMemory.set(recording.id, recording);
export const mustStayOpen = () => onlyInMemory.size > 0;

/** Uploads everything that is still on the phone. Returns what stopped it, if anything did. */
export function sync(): Promise<SyncProblem | undefined> {
  // One at a time, also across tabs.
  return navigator.locks.request("sync", async () => {
    let problem: SyncProblem | undefined;
    await finishAbandoned().catch((error) => console.error("Checking for unfinished recordings failed", error));

    const waiting = await listStored();
    for (const recording of waiting) {
      problem = await attempt(async () => {
        const audio = new Blob(await store.readChunks(recording.id), { type: recording.audioType });
        if (audio.size > 0) await upload(recording, audio);
        await store.removeRecording(recording.id);
      }, problem);
    }
    for (const recording of onlyInMemory.values()) {
      problem = await attempt(async () => {
        await upload(recording, recording.audio);
        onlyInMemory.delete(recording.id);
        await store.removeRecording(recording.id).catch(() => {});
      }, problem);
    }

    const stillHere = new Set((await listWaiting()).map(({ id }) => id));
    for (const [id, answers] of finishedAnswers()) {
      if (stillHere.has(id)) continue; // the recording goes first
      problem = await attempt(async () => {
        await saveAnswers(id, answers).catch((error) => {
          // The dream has been deleted, so its answers can go as well.
          if (!(error instanceof ApiError && error.status === 404)) throw error;
        });
        removeAnswers(id);
      }, problem);
    }
    return problem;
  });
}

/** Deletes every dream, on the server and on this phone. Waits for a running upload, so nothing comes back. */
export function eraseEverything(): Promise<void> {
  return navigator.locks.request("sync", async () => {
    await deleteEverything();
    for (const { id } of await store.listRecordings()) await store.removeRecording(id);
    onlyInMemory.clear();
    forgetAnswers();
  });
}

export async function listWaiting(): Promise<WaitingRecording[]> {
  const waiting = [...(await listStored()), ...onlyInMemory.values()];
  return waiting.sort((a, b) => b.recordedAt - a.recordedAt);
}

/** Finished recordings in the phone's storage, oldest first. */
async function listStored(): Promise<Required<store.StoredRecording>[]> {
  const recordings: store.StoredRecording[] = await store.listRecordings().catch(() => []);
  return recordings
    .filter((recording): recording is Required<store.StoredRecording> => recording.durationMs !== undefined)
    .filter((recording) => !onlyInMemory.has(recording.id))
    .sort((a, b) => a.recordedAt - b.recordedAt);
}

/** If the app was closed in the middle of a recording, keep what was captured until then. */
async function finishAbandoned(): Promise<void> {
  for (const recording of await store.listRecordings()) {
    if (recording.durationMs !== undefined) continue;
    await navigator.locks.request(recordingLock(recording.id), { ifAvailable: true }, async (lock) => {
      if (!lock) return; // still recording
      const chunks = await store.readChunks(recording.id);
      await store.saveRecording({ ...recording, durationMs: chunks.length * 1000 });
    });
  }
}

async function attempt(work: () => Promise<void>, earlier?: SyncProblem): Promise<SyncProblem | undefined> {
  try {
    await work();
    return earlier;
  } catch (error) {
    console.error("Upload failed", error);
    if (error instanceof ApiError && error.status === 0) return "offline";
    if (error instanceof ApiError && error.status === 401) return "login";
    if (error instanceof ApiError && error.status === 507) return "full";
    return "server";
  }
}

/** Returns only once the server has confirmed that it has everything. */
async function upload(recording: Required<store.StoredRecording>, audio: Blob): Promise<void> {
  const { id, recordedAt, durationMs, audioType } = recording;
  if ((await startUpload(id, { recordedAt, durationMs, audioType, audioBytes: audio.size })).saved === true) return;
  for (let part = 0; part < partCount(audio.size); part++) {
    await uploadPart(id, part, await toBase64(audio.slice(part * PART_BYTES, (part + 1) * PART_BYTES)));
  }
  if ((await finishUpload(id)).saved !== true) throw new Error("The server didn’t confirm the save.");
}

function toBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^[^,]*,/, ""));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}
