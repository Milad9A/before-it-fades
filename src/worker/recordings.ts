// Which recordings are kept, and how much room they and the pictures take. Everybody has their own share.
// A recording is never deleted automatically while its dream has no text, and never when it is starred.

import type { StorageInfo } from "../shared";
import { HttpError, json, readJson } from "./http";
import { OWNER, OWNER_RECORDINGS, PERSON_RECORDINGS, SHARED_RECORDINGS, WAITING_RECORDINGS } from "./settings";

/** The size of a recording in the database, where it is base64 text. */
const STORED_SIZE = "(audio_bytes + 2) / 3 * 4";
/** Only the dreams with a recording or a picture. This way everybody else's texts don't have to be read. */
const DREAMS_WITH_MEDIA = "dreams INDEXED BY dreams_with_media WHERE (audio != 'deleted' OR picture_bytes > 0)";
export const storedSize = (bytes: number) => Math.ceil(bytes / 3) * 4;

const shareOf = (account: number) => (account === OWNER ? OWNER_RECORDINGS : PERSON_RECORDINGS);

const wantsRecordings = async (env: Env, account: number) =>
  (await env.TEXT_DB.prepare("SELECT keep_recordings FROM accounts WHERE id = ?").bind(account).first("keep_recordings")) === 1;

/** Whether everybody but the owner together still has room for more. The owner's share is always free for the owner. */
const isRoomLeft = async (env: Env, account: number, bytes = 0) =>
  account === OWNER || (await sharedBytes(env)) + bytes <= SHARED_RECORDINGS;

/** Otherwise a new recording only stays until its text is there. */
export const keepsRecordings = async (env: Env, account: number) =>
  (await wantsRecordings(env, account)) && (await isRoomLeft(env, account));

export async function saveSettings(request: Request, env: Env, account: number): Promise<Response> {
  const { keepRecordings } = await readJson<Pick<StorageInfo, "keepRecordings">>(request);
  if (typeof keepRecordings !== "boolean") throw new HttpError(400, "This setting can’t be saved.");
  await env.TEXT_DB.batch([
    env.TEXT_DB.prepare("UPDATE accounts SET keep_recordings = ? WHERE id = ?").bind(keepRecordings ? 1 : 0, account),
    // Turning it on also saves the ones that were waiting for their text. Turning it off only affects new dreams.
    ...(keepRecordings
      ? [env.TEXT_DB.prepare("UPDATE dreams SET audio = 'kept' WHERE audio = 'temporary' AND account_id = ?").bind(account)]
      : []),
  ]);
  return readStorage(env, account);
}

export async function readStorage(env: Env, account: number): Promise<Response> {
  const usage = await env.TEXT_DB.prepare(
    `SELECT COUNT(*) AS dreams, COALESCE(SUM(audio != 'deleted'), 0) AS recordings,
       COALESCE(SUM(CASE WHEN audio != 'deleted' THEN ${STORED_SIZE} END), 0) AS recordingBytes,
       COALESCE(SUM(picture_bytes > 0), 0) AS pictures, COALESCE(SUM(picture_bytes), 0) AS pictureBytes,
       COALESCE(SUM(OCTET_LENGTH(COALESCE(title, '')) + OCTET_LENGTH(COALESCE(transcript, ''))), 0) AS textBytes,
       COALESCE(SUM(example), 0) AS examples
     FROM dreams WHERE account_id = ? AND status != 'uploading'`,
  )
    .bind(account)
    .first<Omit<StorageInfo, "recordingLimit" | "keepRecordings" | "roomLeft">>();
  return json({
    ...usage!,
    recordingLimit: shareOf(account),
    keepRecordings: await wantsRecordings(env, account),
    roomLeft: await isRoomLeft(env, account),
  } satisfies StorageInfo);
}

/** The audio goes first: if anything fails in between, the dream still counts as having a recording. */
export async function deleteRecordings(env: Env, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const list = JSON.stringify(ids);
  await env.RECORDINGS_DB.prepare("DELETE FROM recording_parts WHERE dream_id IN (SELECT value FROM json_each(?))").bind(list).run();
  await env.TEXT_DB.prepare("UPDATE dreams SET audio = 'deleted' WHERE id IN (SELECT value FROM json_each(?))").bind(list).run();
}

/** Audio and pictures of dreams that are about to be deleted. They go first, so that nothing is left without a dream. */
export async function eraseMedia(env: Env, ids: string[]): Promise<void> {
  const list = JSON.stringify(ids);
  await env.RECORDINGS_DB.batch(
    ["recording_parts", "pictures"].map((table) =>
      env.RECORDINGS_DB.prepare(`DELETE FROM ${table} WHERE dream_id IN (SELECT value FROM json_each(?))`).bind(list),
    ),
  );
}

/** With "keep recordings" off, a recording goes as soon as its text is there. */
export async function deleteTemporary(env: Env): Promise<void> {
  const { results } = await env.TEXT_DB.prepare(
    `SELECT id FROM ${DREAMS_WITH_MEDIA} AND audio = 'temporary' AND starred = 0 AND transcript != ''`,
  ).all<{ id: string }>();
  await deleteRecordings(env, results.map(({ id }) => id));
}

/** What an account's recordings and pictures take up, without the recording of one dream. */
async function usedBytes(env: Env, account: number, exceptId = ""): Promise<number> {
  const used = await env.TEXT_DB.prepare(
    `SELECT SUM(picture_bytes + CASE WHEN audio != 'deleted' AND id != ? THEN ${STORED_SIZE} ELSE 0 END) AS used
     FROM ${DREAMS_WITH_MEDIA} AND account_id = ?`,
  )
    .bind(exceptId, account)
    .first<number>("used");
  return used ?? 0;
}

async function sharedBytes(env: Env): Promise<number> {
  const used = await env.TEXT_DB.prepare(
    `SELECT SUM(picture_bytes + CASE WHEN audio != 'deleted' THEN ${STORED_SIZE} ELSE 0 END) AS used
     FROM ${DREAMS_WITH_MEDIA} AND account_id != ${OWNER}`,
  ).first<number>("used");
  return used ?? 0;
}

export const hasRoomFor = async (env: Env, account: number, bytes: number) =>
  (await usedBytes(env, account)) + bytes <= shareOf(account) && (await isRoomLeft(env, account, bytes));

/** Deletes the account's oldest recordings if a new one wouldn't fit any more. Never anybody else's. */
export async function makeRoom(env: Env, account: number, id: string, audioBytes: number): Promise<void> {
  const size = storedSize(audioBytes);
  if (account !== OWNER && (await sharedBytes(env)) + size > SHARED_RECORDINGS + WAITING_RECORDINGS) {
    throw new HttpError(503, "The storage that everybody shares is full. Your dream waits on your phone.");
  }
  let excess = (await usedBytes(env, account, id)) + size - shareOf(account);
  if (excess <= 0) return;

  const { results } = await env.TEXT_DB.prepare(
    `SELECT id, ${STORED_SIZE} AS size FROM dreams
     WHERE account_id = ? AND audio != 'deleted' AND starred = 0 AND transcript != '' AND id != ? ORDER BY recorded_at`,
  )
    .bind(account, id)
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
