// Logging in with an email address and a password. There is one account, and only the setup code can create it.
//
// A password has to be slow to check, so that a stolen database is no use for guessing it. That takes far longer
// than the 10 ms of CPU a request may use here, so the phone does the slow part (src/app/password.ts) and sends
// the key that comes out. The server stores a hash of that key, and never sees the password itself.

import { isEmail, tidyEmail } from "../shared";
import { HttpError, readJson } from "./http";
import { readProfile } from "./profile";
import { base64url, newSession, sha256, WITH_PASSWORD, type Session } from "./sessions";
import { MIN_SETUP_CODE_LENGTH } from "./settings";

const MINUTE = 60_000;
/** Wrong passwords are counted for this long. */
const COUNTED_FOR = 15 * MINUTE;
const MOST_TRIES = 10;
/** From everywhere together, so that using many addresses doesn't help much. */
const MOST_TRIES_TOTAL = 50;

interface Account {
  email: string | null;
  salt: string | null;
  hash: string | null;
}

const readAccount = async (env: Env): Promise<Account> =>
  (await env.TEXT_DB.prepare("SELECT email, salt, hash FROM account").first<Account>())!;

const hashKey = async (salt: string, key: string) => base64url.encode(await sha256(`${salt}:${key}`));

interface NewLogin {
  email: string;
  key: string;
}

/** Checks a new email address and key, and returns the statement that saves them. */
async function saveLogin(env: Env, { email, key }: Partial<NewLogin>): Promise<D1PreparedStatement> {
  if (typeof email !== "string" || !isEmail(email)) throw new HttpError(400, "That doesn’t look like an email address.");
  if (!isKey(key)) throw new HttpError(400, "The password is missing.");
  const salt = base64url.encode(crypto.getRandomValues(new Uint8Array(16)));
  return env.TEXT_DB.prepare("UPDATE account SET email = ?, salt = ?, hash = ?").bind(
    tidyEmail(email),
    salt,
    await hashKey(salt, key),
  );
}

/** 32 bytes as base64url. */
const isKey = (key: unknown): key is string => typeof key === "string" && /^[\w-]{43}$/.test(key);

// ---- Registering, with the one-time setup code. Also the way back in after forgetting the password. ----

export async function register(request: Request, env: Env): Promise<Response> {
  const body = await readJson<NewLogin & { code: string }>(request);
  const codeHash = await checkSetupCode(env, body.code);
  const save = await saveLogin(env, body);
  const session = await newSession(env, WITH_PASSWORD);
  try {
    // One transaction: the code can only be used once, even if two requests arrive together.
    await env.TEXT_DB.batch([
      env.TEXT_DB.prepare("INSERT INTO used_setup_codes (hash, used_at) VALUES (?, ?)").bind(codeHash, Date.now()),
      save,
      env.TEXT_DB.prepare("DELETE FROM sessions"),
      env.TEXT_DB.prepare("DELETE FROM login_attempts"),
      ...session.statements,
    ]);
  } catch (error) {
    console.error("Registering failed", error);
    throw new HttpError(409, "The login couldn’t be saved. Please try again.");
  }
  return session.response();
}

/** Returns the hash of the setup code if the code is right and still unused. */
async function checkSetupCode(env: Env, code: unknown): Promise<string> {
  const expected = env.SETUP_CODE?.trim() ?? "";
  if (!expected) throw new HttpError(503, "The setup code isn’t set in Cloudflare yet.");
  if (expected.length < MIN_SETUP_CODE_LENGTH) {
    throw new HttpError(503, `The setup code in Cloudflare needs at least ${MIN_SETUP_CODE_LENGTH} characters.`);
  }
  const [expectedHash, givenHash] = await Promise.all([sha256(expected), sha256(String(code ?? "").trim())]);
  if (!crypto.subtle.timingSafeEqual(expectedHash, givenHash)) throw new HttpError(403, "That setup code isn’t right.");

  const hash = base64url.encode(expectedHash);
  if (await env.TEXT_DB.prepare("SELECT 1 FROM used_setup_codes WHERE hash = ?").bind(hash).first()) {
    throw new HttpError(403, "That setup code has been used. Set a new one in Cloudflare first.");
  }
  return hash;
}

// ---- Logging in ----

export async function login(request: Request, env: Env): Promise<Response> {
  const { email, key } = await readJson<NewLogin>(request);
  const account = await readAccount(env);
  if (!account.hash) {
    throw new HttpError(403, "There’s no password yet. Log in with Face ID and add one in your profile, or use a setup code.");
  }
  await limitTries(request, env, async () => {
    const isRight = await isRightKey(account, key); // checked in any case, so the time it takes says nothing about the email
    return isRight && tidyEmail(String(email)) === account.email;
  }, "The email or the password isn’t right.");

  const session = await newSession(env, WITH_PASSWORD);
  await env.TEXT_DB.batch(session.statements);
  return session.response();
}

async function isRightKey({ salt, hash }: Account, key: unknown): Promise<boolean> {
  const [given, expected] = await Promise.all([hashKey(salt ?? "", String(key)).then(sha256), sha256(hash ?? "")]);
  return hash !== null && crypto.subtle.timingSafeEqual(given, expected);
}

/** Every try is counted before it is checked, so that many at the same time don't get past the limit. */
async function limitTries(request: Request, env: Env, check: () => Promise<boolean>, message: string): Promise<void> {
  const now = Date.now();
  // Of an IPv6 address, the first half stands for one connection. Only a hash is stored, and not for long.
  const ip = request.headers.get("cf-connecting-ip") ?? "";
  const address = base64url.encode(await sha256(ip.includes(":") ? ip.split(":").slice(0, 4).join(":") : ip));
  const [, counted] = await env.TEXT_DB.batch([
    env.TEXT_DB.prepare("DELETE FROM login_attempts WHERE at < ?").bind(now - COUNTED_FOR),
    env.TEXT_DB.prepare(
      `INSERT INTO login_attempts (address, at) SELECT ?1, ?2
       WHERE (SELECT COUNT(*) FROM login_attempts WHERE address = ?1) < ?3 AND (SELECT COUNT(*) FROM login_attempts) < ?4`,
    ).bind(address, now, MOST_TRIES, MOST_TRIES_TOTAL),
  ]);
  if (!counted!.meta.changes) {
    throw new HttpError(429, "Too many wrong passwords. Please wait 15 minutes, or log in with Face ID.");
  }
  if (!(await check())) throw new HttpError(403, message);
  await env.TEXT_DB.prepare("DELETE FROM login_attempts WHERE address = ?").bind(address).run();
}

// ---- Changing how you log in ----

/** Without a password there is nothing to ask for, and Face ID has just proved who you are. */
export async function needsPassword(env: Env, session: Session): Promise<boolean> {
  const { hash } = await readAccount(env);
  if (!hash) return false;
  if (!session.loggedInWith || session.loggedInWith === WITH_PASSWORD) return true;
  return !(await env.TEXT_DB.prepare("SELECT 1 FROM credentials WHERE id = ?").bind(session.loggedInWith).first());
}

/** For changes that would let somebody in for good, if they only had your unlocked phone for a minute. */
export async function confirmOwner(request: Request, env: Env, session: Session, currentKey: unknown): Promise<void> {
  if (!(await needsPassword(env, session))) return;
  const account = await readAccount(env);
  await limitTries(request, env, () => isRightKey(account, currentKey), "Your current password isn’t right.");
}

/** Sets the email address and password, and logs out every other device. */
export async function changeLogin(request: Request, env: Env, session: Session): Promise<Response> {
  const body = await readJson<NewLogin & { currentKey: string }>(request);
  const save = await saveLogin(env, body);
  await confirmOwner(request, env, session, body.currentKey);
  await env.TEXT_DB.batch([save, env.TEXT_DB.prepare("DELETE FROM sessions WHERE token_hash != ?").bind(session.tokenHash)]);
  return readProfile(env, session);
}
