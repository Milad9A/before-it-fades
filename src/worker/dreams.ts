import {
  MAX_TITLE,
  MAX_TRANSCRIPT,
  MAX_VIVIDNESS,
  partCount,
  PART_BYTES,
  type Answers,
  type Dream,
  type DreamEdit,
  type DreamStatus,
  type RecordingInfo,
} from "../shared";
import { processDream } from "./ai";
import { HttpError, json, readJson } from "./http";
import { addLabels, allLabels, readLabels, removeLabels, removeUnusedLabels } from "./labels";
import { mayTry } from "./limits";
import { deleteRecordings, eraseMedia, keepsRecordings, makeRoom, storedSize } from "./recordings";
import { DREAMS_A_DAY, DREAMS_PER_PAGE, MAX_PARTS } from "./settings";

const MINUTE = 60_000;
const DAY = 1440 * MINUTE;
/** A step that takes longer than this was cut off. */
export const STALE_AFTER = 3 * MINUTE;
const MAX_AUTOMATIC_ATTEMPTS = 5;

interface DreamRow {
  id: string;
  account_id: number;
  recorded_at: number;
  duration_ms: number;
  status: DreamStatus;
  status_at: number;
  title: string | null;
  transcript: string | null;
  labels: string;
  error: string | null;
  attempts: number;
  audio_type: string;
  audio_bytes: number;
  audio: "kept" | "temporary" | "deleted";
  picture_bytes: number;
  starred: number;
  vividness: number | null;
  lucid: number;
  example: number;
  public: number | null;
}

const SELECT_DREAM = `SELECT dreams.*, (
    SELECT json_group_array(json_object('kind', kind, 'name', name))
    FROM dream_labels JOIN labels ON labels.id = label_id WHERE dream_id = dreams.id
  ) AS labels FROM dreams`;

const SEARCH_TEXT = `LOWER(COALESCE(title, '') || ' ' || COALESCE(transcript, '') || ' ' || COALESCE((
    SELECT GROUP_CONCAT(name, ' ') FROM dream_labels JOIN labels ON labels.id = label_id WHERE dream_id = dream.id
  ), ''))`;

/**
 * Every request about one dream goes through here first, so nobody can read or change somebody else's.
 * It says "not there" either way, and only a new dream may be missing, or one that is deleted twice.
 */
export async function requireOwnDream(env: Env, account: number, id: string, mayBeMissing: boolean): Promise<void> {
  const row = await env.TEXT_DB.prepare("SELECT account_id FROM dreams WHERE id = ?").bind(id).first<Pick<DreamRow, "account_id">>();
  if (row ? row.account_id !== account : !mayBeMissing) throw new HttpError(404, "This dream isn’t there.");
}

// ---- Saving: details first, then the parts, then a check that everything arrived ----

export async function startUpload(request: Request, env: Env, account: number, id: string): Promise<Response> {
  const info = await readJson<RecordingInfo>(request);
  const { recordedAt, durationMs, audioType, audioBytes } = info;
  if (
    !isCount(recordedAt) || !isCount(durationMs) || !isCount(audioBytes) || audioBytes === 0 ||
    typeof audioType !== "string" || !/^audio\/[\w.+-]+(;.*)?$/.test(audioType) || audioType.length > 100
  ) {
    throw new HttpError(400, "The recording’s details are incomplete.");
  }
  if (partCount(audioBytes) > MAX_PARTS) throw new HttpError(413, "This recording is too long to save.");

  const status = await env.TEXT_DB.prepare("SELECT status FROM dreams WHERE id = ?").bind(id).first<string>("status");
  if (!status && !(await mayTry(env, "dream", account, DREAMS_A_DAY, DAY))) {
    throw new HttpError(429, "That’s a lot of dreams for one day. The rest waits on your phone until tomorrow.");
  }
  if (!status || status === "uploading") await makeRoom(env, account, id, audioBytes);
  // Only public if the account already was when the dream was told, and not when it is uploaded.
  await env.TEXT_DB.prepare(
    `INSERT INTO dreams (id, recorded_at, duration_ms, status, status_at, audio_type, audio_bytes, audio, account_id, public)
     VALUES (?1, ?2, ?3, 'uploading', ?4, ?5, ?6, ?7, ?8,
       (SELECT 1 FROM accounts WHERE id = ?8 AND public_since <= ?2))
     ON CONFLICT (id) DO UPDATE SET
       recorded_at = ?2, duration_ms = ?3, status_at = ?4, audio_type = ?5, audio_bytes = ?6
     WHERE status = 'uploading' AND account_id = ?8`,
  )
    .bind(id, recordedAt, durationMs, Date.now(), audioType, audioBytes, (await keepsRecordings(env, account)) ? "kept" : "temporary", account)
    .run();

  const dream = await findDream(env, id);
  if (dream.audio_bytes !== audioBytes) throw new HttpError(409, "A different recording is saved under this id.");
  return json({ saved: dream.status !== "uploading" });
}

export async function savePart(request: Request, env: Env, id: string, part: number): Promise<Response> {
  const dream = await findDream(env, id);
  // Once a recording is saved, nothing can overwrite it.
  if (dream.status !== "uploading") throw new HttpError(409, "This recording is already saved.");
  if (part >= partCount(dream.audio_bytes)) throw new HttpError(400, "This part doesn’t belong to the recording.");

  const data = await request.text();
  if (data.length === 0 || data.length > storedSize(PART_BYTES)) {
    throw new HttpError(400, "This part of the recording has the wrong size.");
  }
  await env.RECORDINGS_DB.prepare("INSERT OR REPLACE INTO recording_parts (dream_id, part, data) VALUES (?, ?, ?)")
    .bind(id, part, data)
    .run();
  return json({ ok: true });
}

export async function finishUpload(env: Env, ctx: ExecutionContext, id: string): Promise<Response> {
  const dream = await findDream(env, id);
  if (dream.status === "uploading") {
    const stored = await env.RECORDINGS_DB.prepare(
      "SELECT COUNT(*) AS parts, COALESCE(SUM(LENGTH(data)), 0) AS length FROM recording_parts WHERE dream_id = ? AND part < ?",
    )
      .bind(id, partCount(dream.audio_bytes))
      .first<{ parts: number; length: number }>();
    if (stored?.parts !== partCount(dream.audio_bytes) || stored.length !== storedSize(dream.audio_bytes)) {
      throw new HttpError(409, "The recording didn’t arrive completely.");
    }
    await env.TEXT_DB.prepare("UPDATE dreams SET status = 'saved', status_at = ? WHERE id = ? AND status = 'uploading'")
      .bind(Date.now(), id)
      .run();
    // Carries on for up to 30 seconds if the phone goes back to sleep. If that isn't enough, the app asks again.
    ctx.waitUntil(processDream(env, id));
  }
  return json({ saved: true });
}

// ---- Changing ----

/** What was tapped right after recording. It is added to what the AI finds, whichever comes first. */
export async function saveAnswers(request: Request, env: Env, id: string): Promise<Response> {
  const answers = await readJson<Answers>(request);
  const labels = readLabels(answers.labels);
  const { account_id: account } = await findDream(env, id);
  const hasFeeling = labels.some(({ kind }) => kind === "feeling");
  await env.TEXT_DB.batch([
    ...(hasFeeling
      ? [
          env.TEXT_DB.prepare(
            "DELETE FROM dream_labels WHERE dream_id = ? AND label_id IN (SELECT id FROM labels WHERE kind = 'feeling')",
          ).bind(id),
        ]
      : []),
    ...addLabels(env, id, labels),
    removeUnusedLabels(env, account),
    ...(answers.lucid === true ? [env.TEXT_DB.prepare("UPDATE dreams SET lucid = 1 WHERE id = ?").bind(id)] : []),
  ]);
  return json({ saved: true });
}

export async function editDream(request: Request, env: Env, id: string): Promise<Response> {
  const edit = await readJson<DreamEdit>(request);
  // An earlier version sent every field, which could undo what the AI had added in the meantime.
  if ("labels" in edit) throw new HttpError(409, "The app was just updated. Please close it and open it again.");
  const { title, transcript, vividness, lucid } = edit;
  if (
    !(title === undefined || typeof title === "string") ||
    !(transcript === undefined || (typeof transcript === "string" && transcript.length <= MAX_TRANSCRIPT)) ||
    !(vividness === undefined || vividness === null || (isCount(vividness) && vividness >= 1 && vividness <= MAX_VIVIDNESS)) ||
    !(lucid === undefined || typeof lucid === "boolean")
  ) {
    throw new HttpError(400, "These changes can’t be saved.");
  }
  const added = readLabels(edit.addLabels ?? []);
  const removed = readLabels(edit.removeLabels ?? []);
  const { status, account_id: account } = await findDream(env, id);
  if (status === "uploading") throw new HttpError(409, "This dream is still being uploaded.");

  // ?1 is the dream, ?2 the new value.
  const update = (sql: string, ...values: unknown[]) =>
    env.TEXT_DB.prepare(`UPDATE dreams SET ${sql} WHERE id = ?1`).bind(id, ...values);
  const statements = [...removeLabels(env, id, removed), ...addLabels(env, id, added), removeUnusedLabels(env, account)];
  if (title !== undefined) statements.push(update("title = NULLIF(?2, '')", title.trim().slice(0, MAX_TITLE)));
  if (vividness !== undefined) statements.push(update("vividness = ?2", vividness));
  if (lucid !== undefined) statements.push(update("lucid = ?2", lucid ? 1 : 0));
  if (transcript !== undefined) {
    // Your own text replaces the one that Whisper may still be writing. The title and tags can still follow.
    statements.push(
      update(
        `transcript = ?2, error = NULL, attempts = 0, status_at = ?3,
         status = CASE WHEN ?2 != '' AND status IN ('tagging', 'tagged') THEN status ELSE 'transcribed' END`,
        transcript.trim(),
        Date.now(),
      ),
      env.TEXT_DB.prepare("DELETE FROM dream_vectors WHERE dream_id = ?").bind(id), // made from the old text
    );
  }
  await env.TEXT_DB.batch(statements);
  return json(toDream(await findDream(env, id)));
}

/** A star also rescues a recording that was going to be deleted once its text is there. */
export async function starDream(request: Request, env: Env, id: string): Promise<Response> {
  const { starred } = await readJson<Pick<Dream, "starred">>(request);
  if (typeof starred !== "boolean") throw new HttpError(400, "This star can’t be saved.");
  await env.TEXT_DB.prepare(
    `UPDATE dreams SET starred = ?1, audio = CASE WHEN ?1 AND audio = 'temporary' THEN 'kept' ELSE audio END WHERE id = ?2`,
  )
    .bind(starred ? 1 : 0, id)
    .run();
  return json(toDream(await findDream(env, id)));
}

/** Whether others may read this dream, while its account is public. */
export async function shareDream(request: Request, env: Env, id: string): Promise<Response> {
  const { public: isPublic } = await readJson<Pick<Dream, "public">>(request);
  if (typeof isPublic !== "boolean") throw new HttpError(400, "This setting can’t be saved.");
  await env.TEXT_DB.prepare("UPDATE dreams SET public = ? WHERE id = ? AND example = 0").bind(isPublic ? 1 : 0, id).run();
  return json(toDream(await findDream(env, id)));
}

export async function deleteRecording(env: Env, id: string): Promise<Response> {
  const dream = await findDream(env, id);
  if (!dream.transcript) throw new HttpError(409, "This dream has no text yet, so the recording is all there is of it.");
  await deleteRecordings(env, [id]);
  return json(toDream(await findDream(env, id)));
}

/** Everything of one account. */
export async function deleteEverything(env: Env, account: number): Promise<Response> {
  const { results } = await env.TEXT_DB.prepare("SELECT id FROM dreams WHERE account_id = ?").bind(account).all<{ id: string }>();
  await eraseMedia(env, results.map(({ id }) => id));
  await env.TEXT_DB.batch(
    ["dreams", "labels", "recaps"].map((table) => env.TEXT_DB.prepare(`DELETE FROM ${table} WHERE account_id = ?`).bind(account)),
  );
  return json({ deleted: true });
}

export async function deleteDream(env: Env, account: number, id: string): Promise<Response> {
  // Audio and picture go first: if anything fails, the dream is still listed and can be deleted again.
  await eraseMedia(env, [id]);
  await env.TEXT_DB.batch([
    // A recap could still tell the story of a deleted dream, so it goes too. It can be written again.
    env.TEXT_DB.prepare(
      `DELETE FROM recaps WHERE account_id = ?
         AND EXISTS (SELECT 1 FROM dreams WHERE id = ? AND recorded_at >= from_at AND recorded_at < to_at)`,
    ).bind(account, id),
    env.TEXT_DB.prepare("DELETE FROM dreams WHERE id = ?").bind(id), // its label links and vector go with it
    removeUnusedLabels(env, account),
  ]);
  return json({ deleted: true });
}

// ---- Reading ----

export async function listDreams(env: Env, account: number, url: URL): Promise<Response> {
  const before = Number(url.searchParams.get("before")) || Number.MAX_SAFE_INTEGER;
  const conditions = ["account_id = ?", "status != 'uploading'", "recorded_at < ?"];
  const values: unknown[] = [account, before];

  const kind = url.searchParams.get("kind");
  const name = url.searchParams.get("name");
  if (kind && name) {
    conditions.push(
      "dream.id IN (SELECT dream_id FROM dream_labels JOIN labels ON labels.id = label_id WHERE labels.account_id = ? AND kind = ? AND name = ?)",
    );
    values.push(account, kind, name);
  }
  // Every word has to appear somewhere: in the title, the text or the tags.
  for (const word of (url.searchParams.get("q") ?? "").trim().split(/\s+/).filter(Boolean).slice(0, 8)) {
    conditions.push(`(INSTR(${SEARCH_TEXT}, LOWER(?)) OR INSTR(${SEARCH_TEXT}, LOWER(?)))`);
    values.push(...spellings(word));
  }

  const { results } = await env.TEXT_DB.prepare(
    `SELECT * FROM (${SELECT_DREAM}) AS dream WHERE ${conditions.join(" AND ")} ORDER BY recorded_at DESC LIMIT ?`,
  )
    .bind(...values, DREAMS_PER_PAGE + 1)
    .all<DreamRow>();
  return json({
    dreams: results.slice(0, DREAMS_PER_PAGE).map(toDream),
    more: results.length > DREAMS_PER_PAGE,
  });
}

/** SQLite only ignores case for plain Latin letters, so a word like "über" is also tried as "Über". */
export function spellings(word: string): [string, string] {
  const lower = word.toLocaleLowerCase();
  const [first = ""] = lower;
  return [lower, first.toLocaleUpperCase() + lower.slice(first.length)];
}

export const readDream = async (env: Env, id: string): Promise<Response> => json(toDream(await findDream(env, id)));

export const listLabels = async (env: Env, account: number): Promise<Response> =>
  json({ labels: await allLabels(env, account) });

export async function readPart(env: Env, id: string, part: number): Promise<Response> {
  const data = await env.RECORDINGS_DB.prepare("SELECT data FROM recording_parts WHERE dream_id = ? AND part = ?")
    .bind(id, part)
    .first<string>("data");
  if (data === null) throw new HttpError(404, "This recording isn’t there.");
  return new Response(data, {
    headers: { "content-type": "text/plain", "cache-control": "no-store", "x-content-type-options": "nosniff" },
  });
}

export function toDream(row: DreamRow): Dream {
  // Cut off too often, for example because the recording is too long for the free plan. Trying by hand is still possible.
  const gaveUp = isCutOff(row) && row.attempts >= MAX_AUTOMATIC_ATTEMPTS;
  return {
    id: row.id,
    recordedAt: row.recorded_at,
    durationMs: row.duration_ms,
    status: !gaveUp ? row.status : row.status === "tagging" ? "transcribed" : "failed",
    title: row.title,
    transcript: row.transcript,
    labels: JSON.parse(row.labels),
    error: gaveUp ? "The AI was cut off several times." : row.error,
    audioType: row.audio_type,
    audioBytes: row.audio_bytes,
    audioParts: row.audio === "deleted" ? 0 : partCount(row.audio_bytes),
    pictureBytes: row.picture_bytes,
    starred: row.starred === 1,
    vividness: row.vividness,
    lucid: row.lucid === 1,
    example: row.example === 1,
    public: row.public === 1,
    retry: canContinue(row),
  };
}

const isCutOff = ({ status, status_at }: DreamRow) =>
  (status === "transcribing" || status === "tagging") && Date.now() - status_at > STALE_AFTER;

/** Whether a dream stopped halfway and should be picked up again. */
function canContinue(row: DreamRow): boolean {
  if (isCutOff(row)) return row.attempts < MAX_AUTOMATIC_ATTEMPTS;
  const age = Date.now() - row.status_at;
  const unfinished = row.status === "saved" || row.status === "failed" || (row.status === "transcribed" && !!row.transcript);
  return unfinished && age > (row.error ? 10 : 1) * MINUTE && row.attempts < MAX_AUTOMATIC_ATTEMPTS;
}

export async function findDream(env: Env, id: string): Promise<DreamRow> {
  const row = await env.TEXT_DB.prepare(`${SELECT_DREAM} WHERE dreams.id = ?`).bind(id).first<DreamRow>();
  if (!row) throw new HttpError(404, "This dream isn’t there.");
  return row;
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}
