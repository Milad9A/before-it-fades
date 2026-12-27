// Logging in with a passkey, which on an iPhone means Face ID. Optional, and added by somebody who is logged in.

import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { HttpError, json, readJson } from "./http";
import { confirmPerson } from "./password";
import { isCurrent, readProfile } from "./profile";
import { base64url, newSession, type Session } from "./sessions";
import { APP_NAME } from "./settings";

const CHALLENGE_LIFETIME = 5 * 60_000;

type Purpose = "register" | "login";

// ---- Adding one ----

export async function addOptions(request: Request, env: Env, url: URL, session: Session): Promise<Response> {
  const { currentKey } = await readJson<{ currentKey: string }>(request);
  await confirmPerson(request, env, session, currentKey);
  const account = await env.TEXT_DB.prepare("SELECT email, passkey_user FROM accounts WHERE id = ?")
    .bind(session.account)
    .first<{ email: string | null; passkey_user: string }>();
  const options = await generateRegistrationOptions({
    rpName: APP_NAME,
    rpID: url.hostname,
    userName: account!.email ?? APP_NAME,
    // Its own for every account. A phone replaces a passkey if the same user of the same app adds another one.
    userID: new TextEncoder().encode(account!.passkey_user),
    excludeCredentials: await listPasskeys(env, session.account),
    authenticatorSelection: { residentKey: "required", userVerification: "required" },
  });
  // The challenge is only given out after the check above, and works once. So it also proves that check.
  await saveChallenge(env, options.challenge, "register", session.account);
  return json(options);
}

export async function add(request: Request, env: Env, url: URL, session: Session): Promise<Response> {
  const { response } = await readJson<{ response: RegistrationResponseJSON }>(request);
  if (!response) throw new HttpError(400, "The passkey is missing.");

  const result = await verifyRegistrationResponse({
    response,
    expectedChallenge: (challenge) => useChallenge(env, challenge, "register", session.account),
    expectedOrigin: url.origin,
    expectedRPID: url.hostname,
  }).catch(reject);
  if (!result.verified) return reject();

  const { credential } = result.registrationInfo;
  await env.TEXT_DB.prepare(
    "INSERT INTO credentials (id, public_key, counter, transports, created_at, account_id) VALUES (?, ?, ?, ?, ?, ?)",
  )
    .bind(
      credential.id,
      base64url.encode(credential.publicKey),
      credential.counter,
      JSON.stringify(credential.transports ?? []),
      Date.now(),
      session.account,
    )
    .run();
  return readProfile(env, session);
}

// ---- Logging in ----

export async function loginOptions(env: Env, url: URL): Promise<Response> {
  const options = await generateAuthenticationOptions({ rpID: url.hostname, userVerification: "required" });
  await saveChallenge(env, options.challenge, "login");
  return json(options);
}

export async function loginVerify(request: Request, env: Env, url: URL): Promise<Response> {
  const { response } = await readJson<{ response: AuthenticationResponseJSON }>(request);
  if (typeof response?.id !== "string") throw new HttpError(400, "The passkey is missing.");

  const saved = await env.TEXT_DB.prepare("SELECT id, public_key, counter, account_id FROM credentials WHERE id = ?")
    .bind(response.id)
    .first<{ id: string; public_key: string; counter: number; account_id: number | null }>();
  if (!saved?.account_id) throw new HttpError(403, "This app doesn’t know that passkey.");

  const result = await verifyAuthenticationResponse({
    response,
    expectedChallenge: (challenge) => useChallenge(env, challenge, "login"),
    expectedOrigin: url.origin,
    expectedRPID: url.hostname,
    credential: { id: saved.id, publicKey: base64url.decode(saved.public_key), counter: saved.counter },
  }).catch(reject);
  if (!result.verified) return reject();

  const session = await newSession(env, saved.account_id, saved.id);
  await env.TEXT_DB.batch([
    env.TEXT_DB.prepare("UPDATE credentials SET counter = ? WHERE id = ?").bind(
      result.authenticationInfo.newCounter,
      saved.id,
    ),
    ...session.statements,
  ]);
  return session.response();
}

function reject(error?: unknown): never {
  if (error) console.warn("Passkey check failed", error);
  throw new HttpError(403, "The passkey check didn’t work. Please try again.");
}

const listPasskeys = async (env: Env, account: number) =>
  (await env.TEXT_DB.prepare("SELECT id FROM credentials WHERE account_id = ?").bind(account).all<{ id: string }>()).results;

/** One for adding a passkey only works for the account that asked for it. For logging in, nobody is known yet. */
async function saveChallenge(env: Env, challenge: string, purpose: Purpose, account: number | null = null): Promise<void> {
  const now = Date.now();
  await env.TEXT_DB.batch([
    env.TEXT_DB.prepare("DELETE FROM challenges WHERE expires_at < ?").bind(now),
    env.TEXT_DB.prepare("INSERT INTO challenges (challenge, purpose, expires_at, account_id) VALUES (?, ?, ?, ?)").bind(
      challenge,
      purpose,
      now + CHALLENGE_LIFETIME,
      account,
    ),
  ]);
}

/** Each challenge works once. */
async function useChallenge(env: Env, challenge: string, purpose: Purpose, account: number | null = null): Promise<boolean> {
  const row = await env.TEXT_DB.prepare(
    "DELETE FROM challenges WHERE challenge = ? AND purpose = ? AND expires_at >= ? AND account_id IS ? RETURNING challenge",
  )
    .bind(challenge, purpose, Date.now(), account)
    .first();
  return row !== null;
}

// ---- Removing one ----

/** Removes a passkey and logs out the devices that used it. Without a password, the one in use has to stay. */
export async function remove(env: Env, session: Session, id: string): Promise<Response> {
  const hasPassword = await env.TEXT_DB.prepare("SELECT 1 FROM accounts WHERE id = ? AND hash IS NOT NULL")
    .bind(session.account)
    .first();
  if (!hasPassword) {
    const passkeys = await listPasskeys(env, session.account);
    const current = passkeys.find((passkey) => isCurrent(passkey.id, passkeys.length, session));
    if (!current) throw new HttpError(409, "Please log out and in again first, so the app knows which one is yours.");
    if (current.id === id) throw new HttpError(409, "This is your only way to log in. Add an email and a password first.");
  }
  await env.TEXT_DB.batch([
    env.TEXT_DB.prepare("DELETE FROM sessions WHERE account_id = ? AND (credential_id = ? OR credential_id IS NULL) AND token_hash != ?").bind(
      session.account,
      id,
      session.tokenHash,
    ),
    env.TEXT_DB.prepare("DELETE FROM credentials WHERE id = ? AND account_id = ?").bind(id, session.account),
  ]);
  return readProfile(env, session);
}
