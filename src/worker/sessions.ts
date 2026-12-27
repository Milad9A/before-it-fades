// Who is logged in, and to which account. The database only holds a hash of each token.

import { HttpError, json } from "./http";
import { SESSION_DAYS } from "./settings";

const DAY = 86_400_000;
const COOKIE = "__Host-session";
/** Stands in a session where otherwise the passkey's id is. */
export const WITH_PASSWORD = "password";

export const base64url = {
  encode: (bytes: Uint8Array) =>
    btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", ""),
  decode: (text: string) =>
    Uint8Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")), (char) => char.charCodeAt(0)),
};

export async function sha256(text: string): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
}

const sessionCookie = (token: string, days: number) =>
  `${COOKIE}=${token}; Path=/; Max-Age=${days * 86_400}; Secure; HttpOnly; SameSite=Strict`;

/** `loggedInWith` is the id of a passkey, or WITH_PASSWORD. */
export async function newSession(env: Env, account: number, loggedInWith: string) {
  const token = base64url.encode(crypto.getRandomValues(new Uint8Array(32)));
  const hash = base64url.encode(await sha256(token));
  const now = Date.now();
  return {
    statements: [
      env.TEXT_DB.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(now),
      env.TEXT_DB.prepare("INSERT INTO sessions (token_hash, expires_at, credential_id, account_id) VALUES (?, ?, ?, ?)").bind(
        hash,
        now + SESSION_DAYS * DAY,
        loggedInWith,
        account,
      ),
    ],
    response: () => json({ account }, { headers: { "set-cookie": sessionCookie(token, SESSION_DAYS) } }),
  };
}

function readToken(request: Request): string | undefined {
  const cookies = request.headers.get("cookie")?.split("; ") ?? [];
  return cookies.find((cookie) => cookie.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
}

export interface Session {
  account: number;
  tokenHash: string;
  /** The id of a passkey, WITH_PASSWORD, or null for a login from before the app remembered this. */
  loggedInWith: string | null;
  /** Set when the session was extended. */
  cookie?: string;
}

/** Throws unless the request is logged in. */
export async function requireSession(request: Request, env: Env): Promise<Session> {
  const loggedOut = new HttpError(401, "Please log in.");
  const token = readToken(request);
  if (!token) throw loggedOut;
  const tokenHash = base64url.encode(await sha256(token));
  const now = Date.now();
  const row = await env.TEXT_DB.prepare("SELECT expires_at, credential_id, account_id FROM sessions WHERE token_hash = ? AND expires_at > ?")
    .bind(tokenHash, now)
    .first<{ expires_at: number; credential_id: string | null; account_id: number | null }>();
  if (!row?.account_id) throw loggedOut;

  const session: Session = { account: row.account_id, tokenHash, loggedInWith: row.credential_id };
  if (row.expires_at - now > (SESSION_DAYS * DAY) / 2) return session;
  await env.TEXT_DB.prepare("UPDATE sessions SET expires_at = ? WHERE token_hash = ?")
    .bind(now + SESSION_DAYS * DAY, tokenHash)
    .run();
  return { ...session, cookie: sessionCookie(token, SESSION_DAYS) };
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
