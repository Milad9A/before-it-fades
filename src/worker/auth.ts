import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import type { Passkey } from "../shared";
import { HttpError, json, readJson } from "./http";
import { APP_NAME, MIN_SETUP_CODE_LENGTH, SESSION_DAYS } from "./settings";

const DAY = 86_400_000;
const CHALLENGE_LIFETIME = 5 * 60_000;
const COOKIE = "__Host-session";

// There is only one user, so the passkey always belongs to the same id.
const OWNER_ID = new TextEncoder().encode("owner");

type Purpose = "register" | "login";

const base64url = {
  encode: (bytes: Uint8Array) =>
    btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", ""),
  decode: (text: string) =>
    Uint8Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")), (char) => char.charCodeAt(0)),
};

async function sha256(text: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
}

// ---- Registering, with the one-time setup code ----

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
    throw new HttpError(403, "That setup code has been used. Set a new one in Cloudflare to add a passkey.");
  }
  return hash;
}

export async function registerOptions(request: Request, env: Env, url: URL): Promise<Response> {
  const { code } = await readJson<{ code: string }>(request);
  await checkSetupCode(env, code);
  const { results } = await env.TEXT_DB.prepare("SELECT id FROM credentials").all<{ id: string }>();
  const options = await generateRegistrationOptions({
    rpName: APP_NAME,
    rpID: url.hostname,
    userName: APP_NAME,
    userID: OWNER_ID,
    excludeCredentials: results,
    authenticatorSelection: { residentKey: "required", userVerification: "required" },
  });
  await saveChallenge(env, options.challenge, "register");
  return json(options);
}

export async function registerVerify(request: Request, env: Env, url: URL): Promise<Response> {
  const { code, response } = await readJson<{ code: string; response: RegistrationResponseJSON }>(request);
  const codeHash = await checkSetupCode(env, code);
  if (!response) throw new HttpError(400, "The passkey is missing.");

  const result = await verifyRegistrationResponse({
    response,
    expectedChallenge: (challenge) => useChallenge(env, challenge, "register"),
    expectedOrigin: url.origin,
    expectedRPID: url.hostname,
  }).catch(reject);
  if (!result.verified) return reject();

  const { credential } = result.registrationInfo;
  const session = await newSession(credential.id);
  try {
    // One transaction: the code can only be used once, even if two requests arrive together.
    await env.TEXT_DB.batch([
      env.TEXT_DB.prepare("INSERT INTO used_setup_codes (hash, used_at) VALUES (?, ?)").bind(codeHash, Date.now()),
      env.TEXT_DB.prepare(
        "INSERT INTO credentials (id, public_key, counter, transports, created_at) VALUES (?, ?, ?, ?, ?)",
      ).bind(
        credential.id,
        base64url.encode(credential.publicKey),
        credential.counter,
        JSON.stringify(credential.transports ?? []),
        Date.now(),
      ),
      session.insert(env),
    ]);
  } catch (error) {
    console.error("Saving the passkey failed", error);
    throw new HttpError(409, "The passkey couldn’t be saved. Please try again.");
  }
  return json({ loggedIn: true }, { headers: { "set-cookie": session.cookie } });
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

  const session = await newSession(saved.id);
  await env.TEXT_DB.batch([
    env.TEXT_DB.prepare("UPDATE credentials SET counter = ? WHERE id = ?").bind(
      result.authenticationInfo.newCounter,
      saved.id,
    ),
    env.TEXT_DB.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(Date.now()),
    session.insert(env),
  ]);
  return json({ loggedIn: true }, { headers: { "set-cookie": session.cookie } });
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

// ---- Sessions. The database only holds a hash of each token. ----

const sessionCookie = (token: string, days: number) =>
  `${COOKIE}=${token}; Path=/; Max-Age=${days * 86_400}; Secure; HttpOnly; SameSite=Strict`;

async function newSession(credentialId: string) {
  const token = base64url.encode(crypto.getRandomValues(new Uint8Array(32)));
  const hash = base64url.encode(await sha256(token));
  return {
    cookie: sessionCookie(token, SESSION_DAYS),
    insert: (env: Env) =>
      env.TEXT_DB.prepare("INSERT INTO sessions (token_hash, expires_at, credential_id) VALUES (?, ?, ?)").bind(
        hash,
        Date.now() + SESSION_DAYS * DAY,
        credentialId,
      ),
  };
}

function readToken(request: Request): string | undefined {
  const cookies = request.headers.get("cookie")?.split("; ") ?? [];
  return cookies.find((cookie) => cookie.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
}

/** Throws unless the request is logged in. Returns a new cookie when the session was extended. */
export async function requireSession(request: Request, env: Env): Promise<string | undefined> {
  const loggedOut = new HttpError(401, "Please log in.");
  const token = readToken(request);
  if (!token) throw loggedOut;
  const hash = base64url.encode(await sha256(token));
  const now = Date.now();
  const expiresAt = await env.TEXT_DB.prepare("SELECT expires_at FROM sessions WHERE token_hash = ? AND expires_at > ?")
    .bind(hash, now)
    .first<number>("expires_at");
  if (expiresAt === null) throw loggedOut;

  if (expiresAt - now > (SESSION_DAYS * DAY) / 2) return undefined;
  await env.TEXT_DB.prepare("UPDATE sessions SET expires_at = ? WHERE token_hash = ?")
    .bind(now + SESSION_DAYS * DAY, hash)
    .run();
  return sessionCookie(token, SESSION_DAYS);
}

export async function logout(request: Request, env: Env): Promise<Response> {
  const token = readToken(request);
  if (token) {
    await env.TEXT_DB.prepare("DELETE FROM sessions WHERE token_hash = ?")
      .bind(base64url.encode(await sha256(token)))
      .run();
  }
  return json({ loggedIn: false }, { headers: { "set-cookie": sessionCookie("", 0) } });
}

// ---- Passkeys ----

async function findPasskeys(request: Request, env: Env): Promise<Passkey[]> {
  const { results } = await env.TEXT_DB.prepare(
    "SELECT id, created_at AS createdAt FROM credentials ORDER BY created_at",
  ).all<Omit<Passkey, "current">>();
  const current = await env.TEXT_DB.prepare("SELECT credential_id FROM sessions WHERE token_hash = ?")
    .bind(base64url.encode(await sha256(readToken(request) ?? "")))
    .first<string>("credential_id");
  return results.map((passkey) => ({ ...passkey, current: passkey.id === current || results.length === 1 }));
}

export async function listPasskeys(request: Request, env: Env): Promise<Response> {
  return json({ passkeys: await findPasskeys(request, env) });
}

/** Removes another device's passkey and logs it out. The one in use can't be removed, so you can't lock yourself out. */
export async function removePasskey(request: Request, env: Env, id: string): Promise<Response> {
  const passkeys = await findPasskeys(request, env);
  if (!passkeys.some((passkey) => passkey.current)) {
    throw new HttpError(409, "Please log out and in again first, so the app knows which passkey is yours.");
  }
  if (passkeys.find((passkey) => passkey.id === id)?.current) {
    throw new HttpError(409, "You’re logged in with this passkey, so it can’t be removed.");
  }
  await env.TEXT_DB.batch([
    env.TEXT_DB.prepare("DELETE FROM sessions WHERE credential_id = ? OR credential_id IS NULL").bind(id),
    env.TEXT_DB.prepare("DELETE FROM credentials WHERE id = ?").bind(id),
  ]);
  return listPasskeys(request, env);
}
