// A notification at the time you chose, unless you have already told a dream that day.
// It is sent without any content: the text is in the app (src/app/sw.ts), so Apple's push service learns nothing.

import { HttpError, json, readJson } from "./http";
import { mayTry } from "./limits";
import { base64url } from "./sessions";

const MINUTE = 60_000;
const DAY = 1440 * MINUTE;
/** How long after its time a reminder may still go out, for example when the push service was down. */
const LATEST = 60 * MINUTE;
/** A free Worker may only make a few requests at a time. The rest goes out five minutes later. */
const MOST_AT_ONCE = 15;
const MOST_DEVICES = 10;
const MOST_TESTS_A_DAY = 30;
/** Browsers name their own push service. Only these get a request from here. */
const SERVICES = /(^|\.)(push\.apple\.com|fcm\.googleapis\.com|push\.services\.mozilla\.com|notify\.windows\.com)$/;

interface Reminder {
  endpoint: string;
  account_id: number;
  app: string;
  time: string;
  time_zone: string;
  next_at: number;
}

// ---- Turning it on and off ----

export async function readPushKey(env: Env): Promise<Response> {
  return json({ publicKey: (await pushKey(env)).public_key });
}

export async function saveReminder(request: Request, env: Env, account: number, url: URL): Promise<Response> {
  const { endpoint, time, timeZone } = await readJson<{ endpoint: string; time: string; timeZone: string }>(request);
  if (typeof endpoint !== "string" || endpoint.length > 1000 || !isPushService(endpoint)) {
    throw new HttpError(400, "This browser’s notifications aren’t supported.");
  }
  if (typeof time !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new HttpError(400, "This time can’t be saved.");
  if (typeof timeZone !== "string" || !localClock(Date.now(), timeZone)) throw new HttpError(400, "This time zone isn’t known.");
  // The app also saves without a change. Then the next time stays, so today's reminder doesn't come twice.
  await env.TEXT_DB.batch([
    env.TEXT_DB.prepare(
      `INSERT INTO reminders (endpoint, account_id, app, time, time_zone, next_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (endpoint) DO UPDATE SET account_id = excluded.account_id, app = excluded.app, time = excluded.time,
         time_zone = excluded.time_zone,
         next_at = CASE WHEN time = excluded.time AND time_zone = excluded.time_zone THEN next_at ELSE excluded.next_at END`,
    ).bind(endpoint, account, url.origin, time, timeZone, nextTime(time, timeZone, Date.now())),
    env.TEXT_DB.prepare(
      `DELETE FROM reminders WHERE account_id = ?1 AND rowid NOT IN
         (SELECT rowid FROM reminders WHERE account_id = ?1 ORDER BY rowid DESC LIMIT ${MOST_DEVICES})`,
    ).bind(account),
  ]);
  return json({ saved: true });
}

export async function deleteReminder(request: Request, env: Env, account: number): Promise<Response> {
  const { endpoint } = await readJson<{ endpoint: string }>(request);
  await env.TEXT_DB.prepare("DELETE FROM reminders WHERE endpoint = ? AND account_id = ?").bind(String(endpoint), account).run();
  return json({ saved: true });
}

/** Sends one right away, and says what the push service thought of it. */
export async function tryReminder(request: Request, env: Env, account: number): Promise<Response> {
  const { endpoint } = await readJson<{ endpoint: string }>(request);
  const reminder = await env.TEXT_DB.prepare("SELECT * FROM reminders WHERE endpoint = ? AND account_id = ?")
    .bind(String(endpoint), account)
    .first<Reminder>();
  if (!reminder) throw new HttpError(404, "The reminder is off. Turn it on first.");
  if (!(await mayTry(env, "reminder", account, MOST_TESTS_A_DAY, DAY))) throw new HttpError(429, "That’s enough for today.");
  const answer = await (await pusher(env))(reminder);
  if (!answer.ok) throw new HttpError(502, `The notification service refused: ${answer.status} ${(await answer.text()).slice(0, 200)}`);
  return json({ sent: true });
}

function isPushService(endpoint: string): boolean {
  const url = URL.parse(endpoint);
  return url?.protocol === "https:" && SERVICES.test(url.hostname);
}

// ---- Sending, every five minutes ----

export async function sendReminders(env: Env, now: number): Promise<void> {
  const { results } = await env.TEXT_DB.prepare("SELECT * FROM reminders WHERE next_at <= ? ORDER BY next_at LIMIT ?")
    .bind(now, MOST_AT_ONCE)
    .all<Reminder>();
  if (results.length === 0) return;
  const push = await pusher(env);
  for (const reminder of results) {
    await sendIfDue(env, push, reminder, now).catch((error) => console.error("Sending a reminder failed", error));
  }
}

async function sendIfDue(env: Env, push: Push, reminder: Reminder, now: number): Promise<void> {
  const { endpoint, account_id, time, time_zone, next_at } = reminder;
  const moveTo = (from: number, to: number) =>
    env.TEXT_DB.prepare("UPDATE reminders SET next_at = ? WHERE endpoint = ? AND next_at = ?").bind(to, endpoint, from).run();
  // Moved on before sending, so there is never a second one on the same day.
  const following = nextTime(time, time_zone, now);
  if (!(await moveTo(next_at, following)).meta.changes || now - next_at >= LATEST) return;
  const midnight = now - localClock(now, time_zone)! * MINUTE;
  const told = await env.TEXT_DB.prepare("SELECT 1 FROM dreams WHERE account_id = ? AND recorded_at >= ? AND example = 0 LIMIT 1")
    .bind(account_id, midnight)
    .first();
  if (told) return;

  const answer = await push(reminder).catch((error) => {
    console.error("The push service can’t be reached", error);
  });
  if (answer?.ok) return;
  if (answer?.status === 404 || answer?.status === 410) {
    // The app was removed from the phone, or notifications were turned off.
    await env.TEXT_DB.prepare("DELETE FROM reminders WHERE endpoint = ?").bind(endpoint).run();
  } else if (!answer || answer.status === 429 || answer.status >= 500) {
    await moveTo(following, next_at); // five minutes later there's another try
  } else {
    console.error("The push service refused a reminder", answer.status, await answer.text());
  }
}

const clocks = new Map<string, Intl.DateTimeFormat>();

/** The minutes since midnight in a time zone, or undefined if there is no such zone. */
function localClock(now: number, timeZone: string): number | undefined {
  try {
    let clock = clocks.get(timeZone);
    if (!clock) clocks.set(timeZone, (clock = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit" })));
    return minutesOf(clock.format(now));
  } catch {
    return undefined;
  }
}

const minutesOf = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));

/** When a clock in this time zone shows this time next. */
function nextTime(time: string, timeZone: string, now: number): number {
  const wanted = minutesOf(time);
  const minute = Math.floor(now / MINUTE) * MINUTE;
  const next = minute + ((wanted - localClock(now, timeZone)! + 1439) % 1440 + 1) * MINUTE;
  // If the clocks change on the way, that is an hour off.
  const off = ((wanted - localClock(next, timeZone)! + 2160) % 1440) - 720;
  return next + off * MINUTE;
}

// ---- The push service. It only accepts messages signed with the key that the phone subscribed with. ----

type Push = (reminder: Pick<Reminder, "endpoint" | "app">) => Promise<Response>;

async function pusher(env: Env): Promise<Push> {
  const key = await pushKey(env);
  const algorithm = { name: "ECDSA", namedCurve: "P-256" };
  const privateKey = await crypto.subtle.importKey("jwk", JSON.parse(key.private_key), algorithm, false, ["sign"]);
  const encode = (value: object) => base64url.encode(new TextEncoder().encode(JSON.stringify(value)));
  const sign = async (service: string, app: string) => {
    const claims = { aud: service, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: app };
    const unsigned = `${encode({ typ: "JWT", alg: "ES256" })}.${encode(claims)}`;
    const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, privateKey, new TextEncoder().encode(unsigned));
    return `vapid t=${unsigned}.${base64url.encode(new Uint8Array(signature))}, k=${key.public_key}`;
  };

  const signed = new Map<string, Promise<string>>(); // the same for every phone with the same service
  return async ({ endpoint, app }) => {
    const service = new URL(endpoint).origin;
    const authorization = signed.get(service) ?? sign(service, app);
    signed.set(service, authorization);
    return fetch(endpoint, {
      method: "POST",
      headers: { authorization: await authorization, ttl: `${LATEST / 1000}`, urgency: "high", topic: "reminder" },
    });
  };
}

/** Made by the app itself the first time it's needed. It is only good for sending notifications to your own phone. */
async function pushKey(env: Env): Promise<{ public_key: string; private_key: string }> {
  const read = () =>
    env.TEXT_DB.prepare("SELECT public_key, private_key FROM push_key").first<{ public_key: string; private_key: string }>();
  const existing = await read();
  if (existing) return existing;
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const [publicKey, privateKey] = await Promise.all([
    crypto.subtle.exportKey("raw", pair.publicKey) as Promise<ArrayBuffer>,
    crypto.subtle.exportKey("jwk", pair.privateKey),
  ]);
  await env.TEXT_DB.prepare("INSERT OR IGNORE INTO push_key (id, public_key, private_key) VALUES (1, ?, ?)")
    .bind(base64url.encode(new Uint8Array(publicKey)), JSON.stringify(privateKey))
    .run();
  return (await read())!;
}
