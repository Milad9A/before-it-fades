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
import { confirmOwner } from "./password";
import { isCurrent, readProfile } from "./profile";
import { base64url, newSession, type Session } from "./sessions";
import { APP_NAME } from "./settings";

const CHALLENGE_LIFETIME = 5 * 60_000;

// There is only one account, so a passkey always belongs to the same id.
const OWNER_ID = new TextEncoder().encode("owner");

type Purpose = "register" | "login";

// ---- Adding one ----

export async function addOptions(request: Request, env: Env, url: URL, session: Session): Promise<Response> {
  const { currentKey } = await readJson<{ currentKey: string }>(request);
  await confirmOwner(request, env, session, currentKey);
  const { results } = await env.TEXT_DB.prepare("SELECT id FROM credentials").all<{ id: string }>();
  const email = await env.TEXT_DB.prepare("SELECT email FROM account").first<string>("email");
  const options = await generateRegistrationOptions({
    rpName: APP_NAME,
    rpID: url.hostname,
    userName: email ?? APP_NAME,
    userID: OWNER_ID,
    excludeCredentials: results,
    authenticatorSelection: { residentKey: "required", userVerification: "required" },
  });
  // The challenge is only given out after the check above, and works once. So it also proves that check.
  await saveChallenge(env, options.challenge, "register");
  return json(options);
}

export async function add(request: Request, env: Env, url: URL, session: Session): Promise<Response> {
  const { response } = await readJson<{ response: RegistrationResponseJSON }>(request);
  if (!response) throw new HttpError(400, "The passkey is missing.");

  const result = await verifyRegistrationResponse({
    response,
    expectedChallenge: (challenge) => useChallenge(env, challenge, "register"),
    expectedOrigin: url.origin,
    expectedRPID: url.hostname,
  }).catch(reject);
  if (!result.verified) return reject();

  const { credential } = result.registrationInfo;
  await env.TEXT_DB.prepare(
    "INSERT INTO credentials (id, public_key, counter, transports, created_at) VALUES (?, ?, ?, ?, ?)",
  )
    .bind(
      credential.id,
      base64url.encode(credential.publicKey),
      credential.counter,
      JSON.stringify(credential.transports ?? []),
      Date.now(),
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

  const saved = await env.TEXT_DB.prepare("SELECT id, public_key, counter FROM credentials WHERE id = ?")
    .bind(response.id)
    .first<{ id: string; public_key: string; counter: number }>();
  if (!saved) throw new HttpError(403, "This app doesn’t know that passkey.");

  const result = await verifyAuthenticationResponse({
    response,
    expectedChallenge: (challenge) => useChallenge(env, challenge, "login"),
    expectedOrigin: url.origin,
    expectedRPID: url.hostname,
    credential: { id: saved.id, publicKey: base64url.decode(saved.public_key), counter: saved.counter },
  }).catch(reject);
  if (!result.verified) return reject();

  const session = await newSession(env, saved.id);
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

async function saveChallenge(env: Env, challenge: string, purpose: Purpose): Promise<void> {
  const now = Date.now();
  await env.TEXT_DB.batch([
    env.TEXT_DB.prepare("DELETE FROM challenges WHERE expires_at < ?").bind(now),
    env.TEXT_DB.prepare("INSERT INTO challenges (challenge, purpose, expires_at) VALUES (?, ?, ?)").bind(
      challenge,
      purpose,
      now + CHALLENGE_LIFETIME,
    ),
  ]);
}

/** Each challenge works once. */
async function useChallenge(env: Env, challenge: string, purpose: Purpose): Promise<boolean> {
  const row = await env.TEXT_DB.prepare(
    "DELETE FROM challenges WHERE challenge = ? AND purpose = ? AND expires_at >= ? RETURNING challenge",
  )
    .bind(challenge, purpose, Date.now())
    .first();
  return row !== null;
}

// ---- Removing one ----

/** Removes a passkey and logs out the devices that used it. Without a password, the one in use has to stay. */
export async function remove(env: Env, session: Session, id: string): Promise<Response> {
  const hasPassword = await env.TEXT_DB.prepare("SELECT 1 FROM account WHERE hash IS NOT NULL").first();
  if (!hasPassword) {
    const { results } = await env.TEXT_DB.prepare("SELECT id FROM credentials").all<{ id: string }>();
    const current = results.find((passkey) => isCurrent(passkey.id, results.length, session));
    if (!current) throw new HttpError(409, "Please log out and in again first, so the app knows which one is yours.");
    if (current.id === id) throw new HttpError(409, "This is your only way to log in. Add an email and a password first.");
  }
  await env.TEXT_DB.batch([
    env.TEXT_DB.prepare("DELETE FROM sessions WHERE (credential_id = ? OR credential_id IS NULL) AND token_hash != ?").bind(
      id,
      session.tokenHash,
    ),
    env.TEXT_DB.prepare("DELETE FROM credentials WHERE id = ?").bind(id),
  ]);
  return readProfile(env, session);
}
