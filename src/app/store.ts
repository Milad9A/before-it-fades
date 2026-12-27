// Recordings on the phone. Audio is written here every second while recording,
// and is only removed after the server has confirmed the save.

import type { Owned } from "./account";

export interface StoredRecording extends Owned {
  id: string;
  recordedAt: number;
  audioType: string;
  /** Missing while the recording is still running, or if the app was closed during it. */
  durationMs?: number;
}

export type CompleteRecording = StoredRecording & { durationMs: number };

const RECORDINGS = "recordings";
const CHUNKS = "chunks";

let opening: Promise<IDBDatabase> | undefined;

function open(): Promise<IDBDatabase> {
  opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("before-it-fades", 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(RECORDINGS, { keyPath: "id" });
      request.result.createObjectStore(CHUNKS); // key: [recording id, number]
    };
    request.onsuccess = () => {
      // iOS can drop the connection while the app is in the background; open it again next time.
      request.result.onclose = () => (opening = undefined);
      resolve(request.result);
    };
    request.onerror = () => reject(request.error);
  }).catch((error) => {
    opening = undefined;
    throw error;
  });
  return opening;
}

async function run<T>(mode: IDBTransactionMode, work: (tx: IDBTransaction) => IDBRequest<T>): Promise<T> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([RECORDINGS, CHUNKS], mode, { durability: "strict" });
    const request = work(tx);
    tx.oncomplete = () => resolve(request.result);
    tx.onabort = () => reject(tx.error);
  });
}

const chunksOf = (id: string) => IDBKeyRange.bound([id, 0], [id, Infinity]);

export const saveRecording = (recording: StoredRecording) =>
  run("readwrite", (tx) => tx.objectStore(RECORDINGS).put(recording));

export const saveChunk = (id: string, number: number, data: ArrayBuffer) =>
  run("readwrite", (tx) => tx.objectStore(CHUNKS).put(data, [id, number]));

export const listRecordings = (): Promise<StoredRecording[]> =>
  run("readonly", (tx) => tx.objectStore(RECORDINGS).getAll());

export const readChunks = (id: string): Promise<ArrayBuffer[]> =>
  run("readonly", (tx) => tx.objectStore(CHUNKS).getAll(chunksOf(id)));

export const removeRecording = (id: string) =>
  run("readwrite", (tx) => {
    tx.objectStore(CHUNKS).delete(chunksOf(id));
    return tx.objectStore(RECORDINGS).delete(id);
  });
