// Your name and picture, who can read your dreams, how you log in, and deleting your account.

import { ANIMALS, MAX_NAME, MAX_PHOTO, type Passkey, type Profile } from "../shared";
import { deleteEverything } from "./dreams";
import { HttpError, json, readJson } from "./http";
import { needsPassword } from "./password";
import { logout, type Session } from "./sessions";

export async function readProfile(env: Env, session: Session): Promise<Response> {
  const [account, passkeys] = await env.TEXT_DB.batch<Record<string, unknown>>([
    env.TEXT_DB.prepare("SELECT name, picture, email, public_since AS publicSince FROM accounts WHERE id = ?").bind(session.account),
    env.TEXT_DB.prepare("SELECT id, created_at AS createdAt FROM credentials WHERE account_id = ? ORDER BY created_at").bind(session.account),
  ]);
  const { publicSince, ...shown } = account!.results[0] as Pick<Profile, "name" | "picture" | "email"> & { publicSince: number | null };
  return json({
    account: session.account,
    ...shown,
    public: publicSince !== null,
    needsPassword: await needsPassword(env, session),
    passkeys: (passkeys!.results as unknown as Omit<Passkey, "current">[]).map((passkey, _, all) => ({
      ...passkey,
      current: isCurrent(passkey.id, all.length, session),
    })),
  } satisfies Profile);
}

/** A login from before the app remembered its passkey can only belong to the one that there is. */
export const isCurrent = (id: string, passkeys: number, { loggedInWith }: Session) =>
  id === loggedInWith || (loggedInWith === null && passkeys === 1);

export async function saveProfile(request: Request, env: Env, session: Session): Promise<Response> {
  const { name, picture } = await readJson<Pick<Profile, "name" | "picture">>(request);
  if (name !== undefined && typeof name !== "string") throw new HttpError(400, "This name can’t be saved.");
  if (picture !== undefined && !isPicture(picture)) throw new HttpError(400, "This picture can’t be saved.");
  await env.TEXT_DB.prepare("UPDATE accounts SET name = COALESCE(?, name), picture = COALESCE(?, picture) WHERE id = ?")
    .bind(name?.replace(/\s+/g, " ").trim().slice(0, MAX_NAME) ?? null, picture ?? null, session.account)
    .run();
  return readProfile(env, session);
}

/** One of the animals, or a small JPEG as base64 text. */
const isPicture = (picture: unknown): picture is string =>
  typeof picture === "string" &&
  (ANIMALS.includes(picture) || (picture.length <= MAX_PHOTO && /^\/9j\/[\w+/]+={0,2}$/.test(picture)));

/**
 * Going public only shares older dreams if you want that too, and never one that you kept to yourself before.
 * Going private takes back what was shared, so that nothing old turns up when the account is public again.
 */
export async function setPublic(request: Request, env: Env, session: Session): Promise<Response> {
  const { public: isPublic, older } = await readJson<{ public: boolean; older?: boolean }>(request);
  if (typeof isPublic !== "boolean") throw new HttpError(400, "This setting can’t be saved.");
  await env.TEXT_DB.batch(
    isPublic
      ? [
          env.TEXT_DB.prepare("UPDATE accounts SET public_since = COALESCE(public_since, ?) WHERE id = ?").bind(Date.now(), session.account),
          ...(older === true
            ? [env.TEXT_DB.prepare("UPDATE dreams SET public = 1 WHERE account_id = ? AND public IS NULL AND example = 0").bind(session.account)]
            : []),
        ]
      : [
          env.TEXT_DB.prepare("UPDATE accounts SET public_since = NULL WHERE id = ?").bind(session.account),
          env.TEXT_DB.prepare("UPDATE dreams SET public = NULL WHERE account_id = ? AND public = 1").bind(session.account),
        ],
  );
  return readProfile(env, session);
}

/** Deletes an account with everything in it, and logs out all of its devices. */
export async function leave(request: Request, env: Env, { account }: Session): Promise<Response> {
  // First of all, nobody else sees anything of it any more.
  await env.TEXT_DB.prepare("UPDATE accounts SET public_since = NULL WHERE id = ?").bind(account).run();
  await deleteEverything(env, account);
  await env.TEXT_DB.batch([
    ...["credentials", "sessions", "challenges", "reminders", "ai_usage"].map((table) =>
      env.TEXT_DB.prepare(`DELETE FROM ${table} WHERE account_id = ?`).bind(account),
    ),
    env.TEXT_DB.prepare("DELETE FROM attempts WHERE kind IN ('account', 'dream', 'reminder') AND who = ?").bind(String(account)),
    env.TEXT_DB.prepare("DELETE FROM accounts WHERE id = ?").bind(account),
  ]);
  return logout(request, env);
}
