// A notification at the time you chose, unless you have already told a dream that day.
// It is sent without any content: the text is in the app (src/app/sw.ts), so Apple's push service learns nothing.

import { HttpError, json, readJson } from "./http";
import { base64url } from "./sessions";

const MINUTE = 60_000;
/** How long after its time a reminder may still go out, for example when the push service was down. */
const LATEST = 60;
/** Browsers name their own push service. Only these get a request from here. */
const SERVICES = /(^|\.)(push\.apple\.com|fcm\.googleapis\.com|push\.services\.mozilla\.com|notify\.windows\.com)$/;

interface Reminder {
  endpoint: string;
  app: string;
  time: string;
  time_zone: string;
}

// ---- Turning it on and off ----

export async function readPushKey(env: Env): Promise<Response> {
  return json({ publicKey: (await pushKey(env)).public_key });
}

export async function saveReminder(request: Request, env: Env, url: URL): Promise<Response> {
  const { endpoint, time, timeZone } = await readJson<{ endpoint: string; time: string; timeZone: string }>(request);
  if (typeof endpoint !== "string" || !isPushService(endpoint)) throw new HttpError(400, "This browser’s notifications aren’t supported.");
  if (typeof time !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new HttpError(400, "This time can’t be saved.");
  const clock = localClock(Date.now(), String(timeZone));
  if (!clock) throw new HttpError(400, "This time zone isn’t known.");
  // A time that has already passed today counts from tomorrow. The app also saves without a change, which keeps the day.
  await env.TEXT_DB.prepare(
    `INSERT INTO reminders (endpoint, app, time, time_zone, last_day) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (endpoint) DO UPDATE SET app = excluded.app, time = excluded.time, time_zone = excluded.time_zone,
       last_day = CASE WHEN time = excluded.time AND time_zone = excluded.time_zone THEN last_day ELSE excluded.last_day END`,
  )
    .bind(endpoint, url.origin, time, timeZone, minutesOf(time) <= clock.minutes ? clock.day : null)
    .run();
  return json({ saved: true });
}

export async function deleteReminder(request: Request, env: Env): Promise<Response> {
  const { endpoint } = await readJson<{ endpoint: string }>(request);
  await env.TEXT_DB.prepare("DELETE FROM reminders WHERE endpoint = ?").bind(String(endpoint)).run();
  return json({ saved: true });
}

/** Sends one right away, and says what the push service thought of it. */
export async function tryReminder(request: Request, env: Env): Promise<Response> {
  const { endpoint } = await readJson<{ endpoint: string }>(request);
  const reminder = await env.TEXT_DB.prepare("SELECT * FROM reminders WHERE endpoint = ?").bind(String(endpoint)).first<Reminder>();
  if (!reminder) throw new HttpError(404, "The reminder is off. Turn it on first.");
  const answer = await push(env, reminder);
  if (!answer.ok) throw new HttpError(502, `The notification service refused: ${answer.status} ${(await answer.text()).slice(0, 200)}`);
  return json({ sent: true });
}

function isPushService(endpoint: string): boolean {
  const url = URL.parse(endpoint);
  return url?.protocol === "https:" && SERVICES.test(url.hostname);
}

// ---- Sending, every five minutes ----

export async function sendReminders(env: Env, now: number): Promise<void> {
  const { results } = await env.TEXT_DB.prepare("SELECT * FROM reminders").all<Reminder>();
  for (const reminder of results) {
    await sendIfDue(env, reminder, now).catch((error) => console.error("Sending a reminder failed", error));
  }
}

async function sendIfDue(env: Env, reminder: Reminder, now: number): Promise<void> {
  const clock = localClock(now, reminder.time_zone);
  if (!clock) return;
  const late = clock.minutes - minutesOf(reminder.time);
  if (late < 0 || late >= LATEST) return;

  // Marked before sending, so there is never a second one on the same day.
  const mark = (day: string | null) =>
    env.TEXT_DB.prepare("UPDATE reminders SET last_day = ? WHERE endpoint = ? AND last_day IS NOT ?").bind(day, reminder.endpoint, day);
  if (!(await mark(clock.day).run()).meta.changes) return;
  const midnight = now - clock.minutes * MINUTE;
  if (await env.TEXT_DB.prepare("SELECT 1 FROM dreams WHERE recorded_at >= ? AND example = 0 LIMIT 1").bind(midnight).first()) return;

  const answer = await push(env, reminder).catch((error) => {
    console.error("The push service can’t be reached", error);
  });
  if (answer?.ok) return;
  if (answer?.status === 404 || answer?.status === 410) {
    // The app was removed from the phone, or notifications were turned off.
    await env.TEXT_DB.prepare("DELETE FROM reminders WHERE endpoint = ?").bind(reminder.endpoint).run();
  } else if (!answer || answer.status === 429 || answer.status >= 500) {
    await mark(null).run(); // five minutes later there's another try
  } else {
    console.error("The push service refused a reminder", answer.status, await answer.text());
  }
}

/** The day and the minutes since midnight in a time zone, or undefined if there is no such zone. */
function localClock(now: number, timeZone: string): { day: string; minutes: number } | undefined {
  try {
    const format = new Intl.DateTimeFormat("en-US", {
      timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
    });
    const parts = Object.fromEntries(format.formatToParts(now).map(({ type, value }) => [type, value]));
    return { day: `${parts.year}-${parts.month}-${parts.day}`, minutes: minutesOf(`${parts.hour}:${parts.minute}`) };
  } catch {
    return undefined;
  }
}

const minutesOf = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));

// ---- The push service. It only accepts messages signed with the key that the phone subscribed with. ----

async function push(env: Env, { endpoint, app }: Reminder): Promise<Response> {
  const key = await pushKey(env);
  const encode = (value: object) => base64url.encode(new TextEncoder().encode(JSON.stringify(value)));
  const expires = Math.floor(Date.now() / 1000) + 12 * 3600;
  const unsigned = `${encode({ typ: "JWT", alg: "ES256" })}.${encode({ aud: new URL(endpoint).origin, exp: expires, sub: app })}`;
  const algorithm = { name: "ECDSA", namedCurve: "P-256" };
  const privateKey = await crypto.subtle.importKey("jwk", JSON.parse(key.private_key), algorithm, false, ["sign"]);
  const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, privateKey, new TextEncoder().encode(unsigned));
  return fetch(endpoint, {
    method: "POST",
    headers: {
      authorization: `vapid t=${unsigned}.${base64url.encode(new Uint8Array(signature))}, k=${key.public_key}`,
      ttl: `${LATEST * 60}`,
      urgency: "high",
      topic: "reminder",
    },
  });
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
