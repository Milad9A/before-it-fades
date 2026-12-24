import { partCount, PART_BYTES, type Dream, type DreamStatus, type RecordingInfo } from "../shared";
import { HttpError, json, readJson } from "./http";
import { DREAMS_PER_PAGE, MAX_PARTS, TRANSCRIPTION_MODEL } from "./settings";

const MINUTE = 60_000;
/** A transcription that takes longer than this was cut off. */
const STALE_AFTER = 3 * MINUTE;
const MAX_AUTOMATIC_ATTEMPTS = 5;

interface DreamRow {
  id: string;
  recorded_at: number;
  duration_ms: number;
  status: DreamStatus;
  status_at: number;
  transcript: string | null;
  error: string | null;
  attempts: number;
  audio_type: string;
  audio_bytes: number;
}

const base64Length = (bytes: number) => Math.ceil(bytes / 3) * 4;

// ---- Saving: details first, then the parts, then a check that everything arrived ----

export async function startUpload(request: Request, env: Env, id: string): Promise<Response> {
  const info = await readJson<RecordingInfo>(request);
  const { recordedAt, durationMs, audioType, audioBytes } = info;
  if (
    !isCount(recordedAt) || !isCount(durationMs) || !isCount(audioBytes) || audioBytes === 0 ||
    typeof audioType !== "string" || !/^audio\/[\w.+-]+(;.*)?$/.test(audioType) || audioType.length > 100
  ) {
    throw new HttpError(400, "The recording’s details are incomplete.");
  }
  if (partCount(audioBytes) > MAX_PARTS) throw new HttpError(413, "This recording is too long to save.");

  await env.TEXT_DB.prepare(
    `INSERT INTO dreams (id, recorded_at, duration_ms, status, status_at, audio_type, audio_bytes)
     VALUES (?1, ?2, ?3, 'uploading', ?4, ?5, ?6)
     ON CONFLICT (id) DO UPDATE SET
       recorded_at = ?2, duration_ms = ?3, status_at = ?4, audio_type = ?5, audio_bytes = ?6
     WHERE status = 'uploading'`,
  )
    .bind(id, recordedAt, durationMs, Date.now(), audioType, audioBytes)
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
  if (data.length === 0 || data.length > base64Length(PART_BYTES)) {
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
    if (stored?.parts !== partCount(dream.audio_bytes) || stored.length !== base64Length(dream.audio_bytes)) {
      throw new HttpError(409, "The recording didn’t arrive completely.");
    }
    await env.TEXT_DB.prepare("UPDATE dreams SET status = 'saved', status_at = ? WHERE id = ? AND status = 'uploading'")
      .bind(Date.now(), id)
      .run();
    // Carries on for up to 30 seconds if the phone goes back to sleep. If that isn't enough, the app asks again.
    ctx.waitUntil(transcribe(env, id));
  }
  return json({ saved: true });
}

// ---- Reading ----

export async function listDreams(env: Env, url: URL): Promise<Response> {
  const before = Number(url.searchParams.get("before")) || Number.MAX_SAFE_INTEGER;
  const { results } = await env.TEXT_DB.prepare(
    "SELECT * FROM dreams WHERE status != 'uploading' AND recorded_at < ? ORDER BY recorded_at DESC LIMIT ?",
  )
    .bind(before, DREAMS_PER_PAGE + 1)
    .all<DreamRow>();
  return json({
    dreams: results.slice(0, DREAMS_PER_PAGE).map(toDream),
    more: results.length > DREAMS_PER_PAGE,
  });
}

export async function readPart(env: Env, id: string, part: number): Promise<Response> {
  const data = await env.RECORDINGS_DB.prepare("SELECT data FROM recording_parts WHERE dream_id = ? AND part = ?")
    .bind(id, part)
    .first<string>("data");
  if (data === null) throw new HttpError(404, "This recording isn’t there.");
  return new Response(data, {
    headers: { "content-type": "text/plain", "cache-control": "no-store", "x-content-type-options": "nosniff" },
  });
}

function toDream(row: DreamRow): Dream {
  const age = Date.now() - row.status_at;
  return {
    id: row.id,
    recordedAt: row.recorded_at,
    durationMs: row.duration_ms,
    status: row.status,
    transcript: row.transcript,
    error: row.error,
    audioType: row.audio_type,
    audioBytes: row.audio_bytes,
    audioParts: partCount(row.audio_bytes),
    retry:
      (row.status === "saved" && age > MINUTE) ||
      (row.status === "transcribing" && age > STALE_AFTER) ||
      (row.status === "failed" && age > 10 * MINUTE && row.attempts < MAX_AUTOMATIC_ATTEMPTS),
  };
}

async function findDream(env: Env, id: string): Promise<DreamRow> {
  const row = await env.TEXT_DB.prepare("SELECT * FROM dreams WHERE id = ?").bind(id).first<DreamRow>();
  if (!row) throw new HttpError(404, "This dream isn’t there.");
  return row;
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

// ---- Transcribing ----

export async function transcribeNow(env: Env, ctx: ExecutionContext, id: string): Promise<Response> {
  await findDream(env, id);
  const work = transcribe(env, id);
  ctx.waitUntil(work); // carries on for a while if the app is closed
  await work;
  return json(toDream(await findDream(env, id)));
}

async function transcribe(env: Env, id: string): Promise<void> {
  const now = Date.now();
  // Claim the dream first, so two requests never transcribe it at the same time.
  const claimed = await env.TEXT_DB.prepare(
    `UPDATE dreams SET status = 'transcribing', status_at = ?1, error = NULL, attempts = attempts + 1
     WHERE id = ?2 AND (status IN ('saved', 'failed')
       OR (status = 'transcribed' AND transcript = '')
       OR (status = 'transcribing' AND status_at < ?3))
     RETURNING audio_bytes`,
  )
    .bind(now, id, now - STALE_AFTER)
    .first<{ audio_bytes: number }>();
  if (!claimed) return;

  try {
    const { results } = await env.RECORDINGS_DB.prepare(
      "SELECT data FROM recording_parts WHERE dream_id = ? AND part < ? ORDER BY part",
    )
      .bind(id, partCount(claimed.audio_bytes))
      .all<{ data: string }>();
    const output = await env.AI.run(TRANSCRIPTION_MODEL, {
      audio: results.map((row) => row.data).join(""),
      // Stops one misheard phrase from repeating through the rest of the text.
      condition_on_previous_text: false,
    });
    await env.TEXT_DB.prepare(
      "UPDATE dreams SET status = 'transcribed', status_at = ?, transcript = ?, language = ? WHERE id = ?",
    )
      .bind(Date.now(), output.text.trim(), output.transcription_info?.language ?? null, id)
      .run();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error("Transcription failed", message);
    // Running out of the daily allowance isn't the recording's fault, so it doesn't count as an attempt.
    const outOfCredit = /3036|daily free allocation/i.test(message);
    await env.TEXT_DB.prepare(
      "UPDATE dreams SET status = 'failed', status_at = ?, error = ?, attempts = attempts - ? WHERE id = ?",
    )
      .bind(
        Date.now(),
        outOfCredit ? "Today’s free transcription is used up. It starts again at midnight UTC." : message.slice(0, 200),
        outOfCredit ? 1 : 0,
        id,
      )
      .run();
  }
}
