// Your name and picture, and how you log in.

import { ANIMALS, MAX_NAME, MAX_PHOTO, type Passkey, type Profile } from "../shared";
import { HttpError, json, readJson } from "./http";
import { needsPassword } from "./password";
import type { Session } from "./sessions";
import { OWNER } from "./settings";

export async function readProfile(env: Env, session: Session): Promise<Response> {
  const [account, passkeys] = await env.TEXT_DB.batch<Record<string, unknown>>([
    env.TEXT_DB.prepare("SELECT name, picture, email FROM accounts WHERE id = ?").bind(session.account),
    env.TEXT_DB.prepare("SELECT id, created_at AS createdAt FROM credentials WHERE account_id = ? ORDER BY created_at").bind(session.account),
  ]);
  return json({
    account: session.account,
    owner: session.account === OWNER,
    ...(account!.results[0] as Pick<Profile, "name" | "picture" | "email">),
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
