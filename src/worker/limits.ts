// Keeps guessing passwords slow, and shares the free allowance fairly.

import { base64url, sha256 } from "./sessions";
import { OWNER, PERSON_NEURONS, SHARED_NEURONS } from "./settings";

const DAY = 86_400_000;

/** Of an IPv6 address, the first half stands for one connection. Only a hash is stored, for a day at most. */
export async function connectionOf(request: Request): Promise<string> {
  const ip = request.headers.get("cf-connecting-ip") ?? "";
  return base64url.encode(await sha256(ip.includes(":") ? ip.split(":").slice(0, 4).join(":") : ip));
}

/** Says whether this may happen once more. It is counted in the same step, so many at the same time don't get past. */
export async function mayTry(env: Env, kind: string, who: string | number, most: number, within: number): Promise<boolean> {
  const now = Date.now();
  const { meta } = await env.TEXT_DB.prepare(
    `INSERT INTO attempts (kind, who, at) SELECT ?1, ?2, ?3
     WHERE (SELECT COUNT(*) FROM attempts WHERE kind = ?1 AND who = ?2 AND at > ?4) < ?5`,
  )
    .bind(kind, String(who), now, now - within, most)
    .run();
  return meta.changes > 0;
}

export const forgetTries = (env: Env, kind: string, who: string) =>
  env.TEXT_DB.prepare("DELETE FROM attempts WHERE kind = ? AND who = ?").bind(kind, who).run();

// ---- The AI. Cloudflare measures its work in neurons, and only 10,000 a day are free. ----

export const OUT_OF_CREDIT = "Today’s free AI allowance is used up. It starts again at midnight UTC.";
export const OUT_OF_SHARE = "Your share of today’s free AI is used up. It starts again at midnight UTC.";
export const isOutOfCredit = (error: unknown) => /3036|daily free allocation/i.test(String(error)) || error instanceof OutOfShare;
export const creditMessage = (error: unknown) => (error instanceof OutOfShare ? error.message : OUT_OF_CREDIT);

class OutOfShare extends Error {}

/** Whisper takes 46.6 neurons a minute. The size is checked too, because the length is only what the app says. */
export const costOfAudio = (durationMs: number, bytes: number) => Math.ceil((Math.max(durationMs / 1000, bytes / 4000) / 60) * 47);
/** Gemma takes 9,091 neurons for a million tokens that it reads, and 27,273 for the ones that it writes. */
export const costOfText = (length: number) => Math.ceil(15 + length / 300);
export const COST_OF_PICTURE = 60;

/**
 * Counts an estimate before the AI is asked, and throws if the account's share of the day is used up. The last thing
 * may go beyond it. Otherwise a long dream would wait forever, if there was a short one every morning.
 */
export async function spend(env: Env, account: number, neurons: number): Promise<void> {
  if (account !== OWNER && neurons > 2 * PERSON_NEURONS) throw new Error("This recording is too long for the free AI.");
  const { meta } = await env.TEXT_DB.prepare(
    `INSERT INTO ai_usage (day, account_id, neurons)
     SELECT ?1, ?2, ?3 FROM (
       SELECT COALESCE(SUM(CASE WHEN account_id = ?2 THEN neurons END), 0) AS own,
         COALESCE(SUM(CASE WHEN account_id != ${OWNER} THEN neurons END), 0) AS shared FROM ai_usage WHERE day = ?1)
     WHERE ?2 = ${OWNER} OR (own < ${PERSON_NEURONS} AND shared + ?3 <= ${SHARED_NEURONS})
     ON CONFLICT (day, account_id) DO UPDATE SET neurons = neurons + excluded.neurons`,
  )
    .bind(today(), account, neurons)
    .run();
  if (!meta.changes) throw new OutOfShare(OUT_OF_SHARE);
}

const today = () => new Date().toISOString().slice(0, 10);

/** Runs every five minutes, so nothing about where somebody connected from is kept for longer than a day. */
export const forgetOldCounts = (env: Env) =>
  env.TEXT_DB.batch([
    env.TEXT_DB.prepare("DELETE FROM attempts WHERE at < ?").bind(Date.now() - DAY),
    env.TEXT_DB.prepare("DELETE FROM ai_usage WHERE day < ?").bind(today()),
  ]);
