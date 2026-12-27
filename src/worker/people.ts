// Who may use the app. Whoever set it up can close it for new people, and only sees how many there are.

import type { People } from "../shared";
import { deleteEverything } from "./dreams";
import { HttpError, json, readJson } from "./http";
import { logout, type Session } from "./sessions";
import { MAX_ACCOUNTS, OWNER } from "./settings";

export const canJoin = async (env: Env) =>
  !(await env.TEXT_DB.prepare("SELECT 1 FROM settings WHERE key = 'joining' AND value = 'closed'").first());

export async function readPeople(env: Env, { account }: Session): Promise<Response> {
  if (account !== OWNER) throw new HttpError(404, "Not found.");
  const accounts = await env.TEXT_DB.prepare("SELECT COUNT(*) AS accounts FROM accounts").first<number>("accounts");
  return json({ accounts: accounts!, most: MAX_ACCOUNTS, open: await canJoin(env) } satisfies People);
}

export async function savePeople(request: Request, env: Env, session: Session): Promise<Response> {
  if (session.account !== OWNER) throw new HttpError(404, "Not found.");
  const { open } = await readJson<People>(request);
  if (typeof open !== "boolean") throw new HttpError(400, "This setting can’t be saved.");
  await env.TEXT_DB.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('joining', ?)").bind(open ? "open" : "closed").run();
  return readPeople(env, session);
}

/** Deletes an account with everything in it, and logs out all of its devices. */
export async function leave(request: Request, env: Env, { account }: Session): Promise<Response> {
  if (account === OWNER) throw new HttpError(409, "This account runs the app, so it has to stay. You can delete every dream in it.");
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
