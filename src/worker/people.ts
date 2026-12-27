// What people see of each other. Every account starts out private, and then nothing of it gets here.

import { MAX_NAME, tidyUsername, type Person, type PublicDream } from "../shared";
import { spellings } from "./dreams";
import { HttpError, json } from "./http";
import { mayTry } from "./limits";
import { readPicture } from "./pictures";
import { DREAMS_PER_PAGE } from "./settings";

const DAY = 86_400_000;
const MOST_FOLLOWS_A_DAY = 200;
const MOST_FOUND = 30;

/** Others see a dream an hour after it was told and written down. Half asleep, you may tell more than you want to share. */
const DELAY = 3_600_000;

/** Every request for somebody else's dream uses this. ?1 is the time an hour ago. */
const PUBLIC_DREAMS = `FROM dreams JOIN accounts ON accounts.id = account_id
  WHERE public = 1 AND public_since IS NOT NULL AND example = 0
    AND status IN ('transcribed', 'tagging', 'tagged') AND transcript != '' AND recorded_at <= ?1 AND status_at <= ?1`;

/** What people see of each other. ?2 is whoever is asking. */
const PERSON = `accounts.id AS account, accounts.name, username,
  CASE WHEN LENGTH(picture) > 20 THEN 'photo' ELSE picture END AS picture,
  EXISTS (SELECT 1 FROM follows WHERE follower_id = ?2 AND followed_id = accounts.id) AS following`;

type PersonRow = Omit<Person, "following"> & { following: number };

const toPerson = ({ account, name, username, picture, following }: PersonRow): Person => ({
  account, name, username, picture, following: following === 1,
});

interface PublicRow extends PersonRow {
  id: string;
  recorded_at: number;
  title: string | null;
  transcript: string;
  labels: string;
  lucid: number;
  picture_bytes: number;
}

/** The newest public dreams: of everybody, of the people you follow, or of one person, who is then named as well. */
export async function listPublic(env: Env, me: number, url: URL): Promise<Response> {
  const before = Number(url.searchParams.get("before")) || Number.MAX_SAFE_INTEGER;
  const account = Number(url.searchParams.get("account")) || null;
  const following = url.searchParams.has("following") ? 1 : 0;
  const { results } = await env.TEXT_DB.prepare(
    `SELECT dreams.id, recorded_at, title, transcript, lucid, picture_bytes, ${PERSON},
       (SELECT json_group_array(json_object('kind', kind, 'name', labels.name))
        FROM dream_labels JOIN labels ON labels.id = label_id WHERE dream_id = dreams.id) AS labels
     ${PUBLIC_DREAMS} AND recorded_at < ?3 AND (?4 IS NULL OR account_id = ?4)
       AND (?5 = 0 OR account_id IN (SELECT followed_id FROM follows WHERE follower_id = ?2))
     ORDER BY recorded_at DESC LIMIT ?6`,
  )
    .bind(Date.now() - DELAY, me, before, account, following, DREAMS_PER_PAGE + 1)
    .all<PublicRow>();
  return json({
    dreams: results.slice(0, DREAMS_PER_PAGE).map(toPublicDream),
    more: results.length > DREAMS_PER_PAGE,
    ...(account && { person: await findPerson(env, me, account) }),
  });
}

const toPublicDream = (row: PublicRow): PublicDream => ({
  id: row.id,
  recordedAt: row.recorded_at,
  title: row.title,
  transcript: row.transcript,
  labels: JSON.parse(row.labels),
  lucid: row.lucid === 1,
  pictureBytes: row.picture_bytes,
  person: toPerson(row),
});

// ---- People. Only public accounts can be found, and followed. ----

async function findPerson(env: Env, me: number, account: number): Promise<Person | null> {
  const row = await env.TEXT_DB.prepare(`SELECT ${PERSON} FROM accounts WHERE id = ?1 AND public_since IS NOT NULL`)
    .bind(account, me)
    .first<PersonRow>();
  return row && toPerson(row);
}

/** Searches by username or name, the best matches first. Without any words, it's the people you follow. */
export async function listPeople(env: Env, me: number, url: URL): Promise<Response> {
  const words = tidyUsername(url.searchParams.get("q") ?? "").slice(0, MAX_NAME);
  const [lower, capital] = spellings(words);
  const query = words
    ? env.TEXT_DB.prepare(
        `SELECT ${PERSON} FROM accounts WHERE public_since IS NOT NULL
           AND (INSTR(username, ?1) OR INSTR(LOWER(name), ?1) OR INSTR(LOWER(name), LOWER(?3)))
         ORDER BY username IS ?1 DESC, INSTR(username, ?1) IS 1 DESC, username LIMIT ${MOST_FOUND}`,
      ).bind(lower, me, capital)
    : env.TEXT_DB.prepare(
        `SELECT ${PERSON} FROM accounts WHERE public_since IS NOT NULL
           AND id IN (SELECT followed_id FROM follows WHERE follower_id = ?2) ORDER BY LOWER(name), username`,
      ).bind(null, me);
  const { results } = await query.all<PersonRow>();
  return json({ people: results.map(toPerson) });
}

export async function follow(env: Env, me: number, account: number): Promise<Response> {
  if (account === me) throw new HttpError(400, "That’s you.");
  if (!(await mayTry(env, "follow", me, MOST_FOLLOWS_A_DAY, DAY))) throw new HttpError(429, "That’s a lot of people for one day.");
  await env.TEXT_DB.prepare(
    "INSERT OR IGNORE INTO follows (follower_id, followed_id) SELECT ?, id FROM accounts WHERE id = ? AND public_since IS NOT NULL",
  )
    .bind(me, account)
    .run();
  const person = await findPerson(env, me, account);
  if (!person) throw new HttpError(404, "This account is private.");
  return json({ following: person.following });
}

export async function unfollow(env: Env, me: number, account: number): Promise<Response> {
  await env.TEXT_DB.prepare("DELETE FROM follows WHERE follower_id = ? AND followed_id = ?").bind(me, account).run();
  return json({ following: false });
}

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
