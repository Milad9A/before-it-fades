// What people see of each other. Every account starts out private, and then nothing of it gets here.

import type { Person, PublicDream } from "../shared";
import { HttpError, json } from "./http";
import { readPicture } from "./pictures";
import { DREAMS_PER_PAGE } from "./settings";

/** Others see a dream an hour after it was told and written down. Half asleep, you may tell more than you want to share. */
const DELAY = 3_600_000;

/** Every request for somebody else's dream uses this. ?1 is the time an hour ago. */
const PUBLIC_DREAMS = `FROM dreams JOIN accounts ON accounts.id = account_id
  WHERE public = 1 AND public_since IS NOT NULL AND example = 0
    AND status IN ('transcribed', 'tagging', 'tagged') AND transcript != '' AND recorded_at <= ?1 AND status_at <= ?1`;

interface PublicRow {
  id: string;
  recorded_at: number;
  title: string | null;
  transcript: string;
  labels: string;
  lucid: number;
  picture_bytes: number;
  account_id: number;
  name: string;
  picture: string;
}

/** The newest public dreams, of everybody or of one person. */
export async function listPublic(env: Env, url: URL): Promise<Response> {
  const before = Number(url.searchParams.get("before")) || Number.MAX_SAFE_INTEGER;
  const account = Number(url.searchParams.get("account")) || null;
  const { results } = await env.TEXT_DB.prepare(
    `SELECT dreams.id, recorded_at, title, transcript, lucid, picture_bytes, account_id, name,
       CASE WHEN LENGTH(picture) > 20 THEN 'photo' ELSE picture END AS picture,
       (SELECT json_group_array(json_object('kind', kind, 'name', labels.name))
        FROM dream_labels JOIN labels ON labels.id = label_id WHERE dream_id = dreams.id) AS labels
     ${PUBLIC_DREAMS} AND recorded_at < ?2 AND (?3 IS NULL OR account_id = ?3) ORDER BY recorded_at DESC LIMIT ?4`,
  )
    .bind(Date.now() - DELAY, before, account, DREAMS_PER_PAGE + 1)
    .all<PublicRow>();
  return json({ dreams: results.slice(0, DREAMS_PER_PAGE).map(toPublicDream), more: results.length > DREAMS_PER_PAGE });
}

const toPublicDream = (row: PublicRow): PublicDream => ({
  id: row.id,
  recordedAt: row.recorded_at,
  title: row.title,
  transcript: row.transcript,
  labels: JSON.parse(row.labels),
  lucid: row.lucid === 1,
  pictureBytes: row.picture_bytes,
  person: { account: row.account_id, name: row.name, picture: row.picture } satisfies Person,
});

export async function readPublicPicture(env: Env, id: string): Promise<Response> {
  const isPublic = await env.TEXT_DB.prepare(`SELECT 1 ${PUBLIC_DREAMS} AND dreams.id = ?2`).bind(Date.now() - DELAY, id).first();
  if (!isPublic) throw new HttpError(404, "This dream isn’t there.");
  return readPicture(env, id);
}

export async function readPhoto(env: Env, account: number): Promise<Response> {
  const photo = await env.TEXT_DB.prepare("SELECT picture FROM accounts WHERE id = ? AND public_since IS NOT NULL AND LENGTH(picture) > 20")
    .bind(account)
    .first<string>("picture");
  if (!photo) throw new HttpError(404, "There is no photo.");
  return new Response(Uint8Array.from(atob(photo), (char) => char.charCodeAt(0)), {
    headers: { "content-type": "image/jpeg", "cache-control": "private, max-age=300", "x-content-type-options": "nosniff" },
  });
}
