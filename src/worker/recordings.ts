// Which recordings are kept, and how much room they and the pictures take. A recording is never deleted automatically while its dream has no text,
// and never when it is starred.

import type { StorageInfo } from "../shared";
import { HttpError, json, readJson } from "./http";
import { RECORDINGS_LIMIT } from "./settings";

const KEEP = "keep_recordings";
/** The size of a recording in the database, where it is base64 text. */
const STORED_SIZE = "(audio_bytes + 2) / 3 * 4";
export const storedSize = (bytes: number) => Math.ceil(bytes / 3) * 4;

export async function keepsRecordings(env: Env): Promise<boolean> {
  const value = await env.TEXT_DB.prepare("SELECT value FROM settings WHERE key = ?").bind(KEEP).first<string>("value");
  return value !== "no";
}

export async function saveSettings(request: Request, env: Env): Promise<Response> {
  const { keepRecordings } = await readJson<Pick<StorageInfo, "keepRecordings">>(request);
  if (typeof keepRecordings !== "boolean") throw new HttpError(400, "This setting can’t be saved.");
  await env.TEXT_DB.batch([
    env.TEXT_DB.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)").bind(KEEP, keepRecordings ? "yes" : "no"),
    // Turning it on also saves the ones that were waiting for their text. Turning it off only affects new dreams.
    ...(keepRecordings ? [env.TEXT_DB.prepare("UPDATE dreams SET audio = 'kept' WHERE audio = 'temporary'")] : []),
  ]);
  return readStorage(env);
}

export async function readStorage(env: Env): Promise<Response> {
  const usage = await env.TEXT_DB.prepare(
    `SELECT COUNT(*) AS dreams, COALESCE(SUM(audio != 'deleted'), 0) AS recordings,
       COALESCE(SUM(CASE WHEN audio != 'deleted' THEN ${STORED_SIZE} END), 0) AS recordingBytes,
       COALESCE(SUM(picture_bytes > 0), 0) AS pictures, COALESCE(SUM(picture_bytes), 0) AS pictureBytes,
       COALESCE(SUM(example), 0) AS examples
     FROM dreams WHERE status != 'uploading'`,
  ).run<Pick<StorageInfo, "dreams" | "recordings" | "recordingBytes" | "pictures" | "pictureBytes" | "examples">>();
  return json({
    ...usage.results[0]!,
    recordingLimit: RECORDINGS_LIMIT,
    textBytes: usage.meta.size_after,
    keepRecordings: await keepsRecordings(env),
  } satisfies StorageInfo);
}

/** The audio goes first: if anything fails in between, the dream still counts as having a recording. */
export async function deleteRecordings(env: Env, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  await env.RECORDINGS_DB.batch(
    ids.map((id) => env.RECORDINGS_DB.prepare("DELETE FROM recording_parts WHERE dream_id = ?").bind(id)),
  );
  await env.TEXT_DB.batch(
    ids.map((id) => env.TEXT_DB.prepare("UPDATE dreams SET audio = 'deleted' WHERE id = ?").bind(id)),
  );
}

/** With "keep recordings" off, a recording goes as soon as its text is there. */
export async function deleteTemporary(env: Env): Promise<void> {
  const { results } = await env.TEXT_DB.prepare(
    "SELECT id FROM dreams WHERE audio = 'temporary' AND starred = 0 AND transcript != ''",
  ).all<{ id: string }>();
  await deleteRecordings(env, results.map(({ id }) => id));
}

/** What recordings and pictures take up, without the recording of one dream. */
async function usedBytes(env: Env, exceptId = ""): Promise<number> {
  const used = await env.TEXT_DB.prepare(
    `SELECT SUM(picture_bytes + CASE WHEN audio != 'deleted' AND id != ? THEN ${STORED_SIZE} ELSE 0 END) AS used FROM dreams`,
  )
    .bind(exceptId)
    .first<number>("used");
  return used ?? 0;
}

export const hasRoomFor = async (env: Env, bytes: number) => (await usedBytes(env)) + bytes <= RECORDINGS_LIMIT;

/** Deletes the oldest recordings if a new one wouldn't fit any more. */
export async function makeRoom(env: Env, id: string, audioBytes: number): Promise<void> {
  let excess = (await usedBytes(env, id)) + storedSize(audioBytes) - RECORDINGS_LIMIT;
  if (excess <= 0) return;

  const { results } = await env.TEXT_DB.prepare(
    `SELECT id, ${STORED_SIZE} AS size FROM dreams
     WHERE audio != 'deleted' AND starred = 0 AND transcript != '' AND id != ? ORDER BY recorded_at`,
  )
    .bind(id)
    .all<{ id: string; size: number }>();
  const oldest: string[] = [];
  for (const recording of results) {
    if (excess <= 0) break;
    oldest.push(recording.id);
    excess -= recording.size;
  }
  // Nothing is deleted if that wouldn't be enough anyway. The new dream waits on the phone.
  if (excess > 0) throw new HttpError(507, "The storage for recordings is full.");
  console.log(`Making room for a new recording: deleting the ${oldest.length} oldest`);
  await deleteRecordings(env, oldest);
}
