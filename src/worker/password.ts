// Accounts, and logging in with an email address and a password.
//
// A password has to be slow to check, so that a stolen database is no use for guessing it. That takes far longer
// than the 10 ms of CPU a request may use here, so the phone does the slow part (src/app/password.ts) and sends
// the key that comes out. The server stores a hash of that key, and never sees the password itself.

import { isEmail, tidyEmail } from "../shared";
import { HttpError, readJson } from "./http";
import { connectionOf, forgetTries, mayTry } from "./limits";
import { canJoin } from "./people";
import { readProfile } from "./profile";
import { base64url, newSession, sha256, WITH_PASSWORD, type Session } from "./sessions";
import { MAX_ACCOUNTS, MIN_SETUP_CODE_LENGTH, OWNER } from "./settings";

const MINUTE = 60_000;
const DAY = 1440 * MINUTE;
/** Wrong passwords are counted for this long. */
const COUNTED_FOR = 15 * MINUTE;
const MOST_TRIES = 10;
/** For one account from everywhere together, so that using many addresses doesn't help much. */
const MOST_TRIES_PER_ACCOUNT = 50;
const MOST_NEW_ACCOUNTS = 5;

interface Secret {
  salt: string | null;
  hash: string | null;
}

const readSecret = async (env: Env, account: number): Promise<Secret> =>
  (await env.TEXT_DB.prepare("SELECT salt, hash FROM accounts WHERE id = ?").bind(account).first<Secret>())!;

const hashKey = async (salt: string, key: string) => base64url.encode(await sha256(`${salt}:${key}`));

interface NewLogin {
  email: string;
  key: string;
}

/** Checks a new email address and key, and returns what to store. */
async function readLogin({ email, key }: Partial<NewLogin>): Promise<[email: string, salt: string, hash: string]> {
  if (typeof email !== "string" || !isEmail(email)) throw new HttpError(400, "That doesn’t look like an email address.");
  if (!isKey(key)) throw new HttpError(400, "The password is missing.");
  const salt = base64url.encode(crypto.getRandomValues(new Uint8Array(16)));
  return [tidyEmail(email), salt, await hashKey(salt, key)];
}

const updateLogin = (env: Env, account: number, login: [string, string, string]) =>
  env.TEXT_DB.prepare("UPDATE accounts SET email = ?, salt = ?, hash = ? WHERE id = ?").bind(...login, account);

/** 32 bytes as base64url. */
const isKey = (key: unknown): key is string => typeof key === "string" && /^[\w-]{43}$/.test(key);

/** Two accounts can't have the same email address. */
function explainConflict(error: unknown): never {
  if (/UNIQUE.*email/i.test(String(error))) throw new HttpError(409, "This email already has an account.");
  throw error;
}

// ---- A new account, for everybody ----

export async function join(request: Request, env: Env): Promise<Response> {
  const login = await readLogin(await readJson<NewLogin>(request));
  if (!(await canJoin(env))) throw new HttpError(403, "New accounts are closed at the moment.");
  if (!(await mayTry(env, "join", await connectionOf(request), MOST_NEW_ACCOUNTS, DAY))) {
    throw new HttpError(429, "Too many new accounts from your connection. Please try again tomorrow.");
  }
  const passkeyUser = base64url.encode(crypto.getRandomValues(new Uint8Array(16)));
  const account = await env.TEXT_DB.prepare(
    `INSERT INTO accounts (created_at, email, salt, hash, passkey_user)
     SELECT ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM accounts) < ${MAX_ACCOUNTS} RETURNING id`,
  )
    .bind(Date.now(), ...login, passkeyUser)
    .first<number>("id")
    .catch(explainConflict);
  if (!account) throw new HttpError(403, "The app is full at the moment: everybody shares one free allowance.");

  const session = await newSession(env, account, WITH_PASSWORD);
  await env.TEXT_DB.batch(session.statements);
  return session.response();
}

// ---- The one-time setup code: the first login of whoever set up the app, and their way back in ----

export async function register(request: Request, env: Env): Promise<Response> {
  const body = await readJson<NewLogin & { code: string }>(request);
  const connection = await connectionOf(request);
  if (!(await mayTry(env, "code", connection, MOST_TRIES, COUNTED_FOR))) {
    throw new HttpError(429, "Too many wrong codes. Please wait 15 minutes.");
  }
  const codeHash = await checkSetupCode(env, body.code);
  const login = await readLogin(body);
  const session = await newSession(env, OWNER, WITH_PASSWORD);
  try {
    // One transaction: the code can only be used once, even if two requests arrive together.
    await env.TEXT_DB.batch([
      env.TEXT_DB.prepare("INSERT INTO used_setup_codes (hash, used_at) VALUES (?, ?)").bind(codeHash, Date.now()),
      updateLogin(env, OWNER, login),
      env.TEXT_DB.prepare("DELETE FROM sessions WHERE account_id = ?").bind(OWNER),
      ...session.statements,
    ]);
  } catch (error) {
    console.error("Registering failed", error);
    explainConflict(error);
  }
  await forgetTries(env, "login", connection);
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
  const account = await env.TEXT_DB.prepare("SELECT id, salt, hash FROM accounts WHERE email = ?")
    .bind(tidyEmail(String(email)))
    .first<Secret & { id: number }>();
  // An unknown email gets the same check and the same answer, so nobody can find out who has an account here.
  const isRight = () => isRightKey(account ?? { salt: null, hash: null }, key);
  await limitTries(request, env, account?.id, isRight, "The email or the password isn’t right.");

  const session = await newSession(env, account!.id, WITH_PASSWORD);
  await env.TEXT_DB.batch(session.statements);
  return session.response();
}

async function isRightKey({ salt, hash }: Secret, key: unknown): Promise<boolean> {
  const [given, expected] = await Promise.all([hashKey(salt ?? "", String(key)).then(sha256), sha256(hash ?? "")]);
  return hash !== null && crypto.subtle.timingSafeEqual(given, expected);
}

async function limitTries(
  request: Request,
  env: Env,
  account: number | undefined,
  check: () => Promise<boolean>,
  message: string,
): Promise<void> {
  const connection = await connectionOf(request);
  const allowed =
    (await mayTry(env, "login", connection, MOST_TRIES, COUNTED_FOR)) &&
    (account === undefined || (await mayTry(env, "account", account, MOST_TRIES_PER_ACCOUNT, COUNTED_FOR)));
  if (!allowed) throw new HttpError(429, "Too many wrong passwords. Please wait 15 minutes, or log in with Face ID.");
  if (!(await check())) throw new HttpError(403, message);
  await forgetTries(env, "login", connection);
}

// ---- Changing how you log in ----

/** Without a password there is nothing to ask for, and Face ID has just proved who you are. */
export async function needsPassword(env: Env, { account, loggedInWith }: Session): Promise<boolean> {
  const { hash } = await readSecret(env, account);
  if (!hash) return false;
  if (!loggedInWith || loggedInWith === WITH_PASSWORD) return true;
  return !(await env.TEXT_DB.prepare("SELECT 1 FROM credentials WHERE id = ? AND account_id = ?").bind(loggedInWith, account).first());
}

/** For changes that would let somebody in for good, if they only had your unlocked phone for a minute. */
export async function confirmPerson(request: Request, env: Env, session: Session, currentKey: unknown): Promise<void> {
  if (!(await needsPassword(env, session))) return;
  const secret = await readSecret(env, session.account);
  await limitTries(request, env, session.account, () => isRightKey(secret, currentKey), "Your current password isn’t right.");
}

/** Sets the email address and password, and logs out every other device. */
export async function changeLogin(request: Request, env: Env, session: Session): Promise<Response> {
  const body = await readJson<NewLogin & { currentKey: string }>(request);
  const login = await readLogin(body);
  await confirmPerson(request, env, session, body.currentKey);
  await env.TEXT_DB.batch([
    updateLogin(env, session.account, login),
    env.TEXT_DB.prepare("DELETE FROM sessions WHERE account_id = ? AND token_hash != ?").bind(session.account, session.tokenHash),
  ]).catch(explainConflict);
  return readProfile(env, session);
}
