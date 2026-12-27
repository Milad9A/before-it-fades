import { processNow } from "./ai";
import * as dreams from "./dreams";
import { addExamples, removeExamples } from "./examples";
import { HttpError, json } from "./http";
import { forgetOldCounts } from "./limits";
import * as passkeys from "./passkeys";
import { changeLogin, join, login } from "./password";
import { readPatterns, writeRecap } from "./patterns";
import { follow, listPeople, listPublic, readPhoto, readPublicPicture, unfollow } from "./people";
import { deletePicture, drawPicture, readPicture } from "./pictures";
import { leave, readProfile, saveProfile, setPublic } from "./profile";
import { readStorage, saveSettings } from "./recordings";
import { deleteReminder, readPushKey, saveReminder, sendReminders, tryReminder } from "./reminders";
import { ensureSchema } from "./schema";
import { logout, requireSession, type Session } from "./sessions";
import { similarDreams } from "./similar";

const DREAM_PATH = /^\/api\/dreams\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(?:\/(complete|process|answers|star|public|recording|picture|similar|parts\/(\d{1,3})))?$/;

export default {
  async fetch(request, env, ctx): Promise<Response> {
    try {
      return await handle(request, env, ctx);
    } catch (error) {
      if (error instanceof HttpError) return json({ error: error.message }, { status: error.status });
      console.error("Unexpected error", error);
      return json({ error: "Something went wrong on the server." }, { status: 500 });
    }
  },
  async scheduled({ scheduledTime }, env): Promise<void> {
    await ensureSchema(env);
    await sendReminders(env, scheduledTime);
    await forgetOldCounts(env);
  },
} satisfies ExportedHandler<Env>;

async function handle(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(request.url);
  const route = `${request.method} ${url.pathname}`;

  // Only this app's own pages may change anything.
  if (request.method !== "GET" && request.headers.get("origin") !== url.origin) {
    throw new HttpError(403, "This request didn’t come from the app.");
  }
  await ensureSchema(env);

  switch (route) {
    case "POST /api/join":
      return join(request, env);
    case "POST /api/login":
      return login(request, env);
    case "POST /api/login/options":
      return passkeys.loginOptions(env, url);
    case "POST /api/login/verify":
      return passkeys.loginVerify(request, env, url);
    case "POST /api/logout":
      return logout(request, env);
  }

  // Everything below needs a login.
  const session = await requireSession(request, env);
  const response = await handleLoggedIn(route, request, env, ctx, url, session);
  if (session.cookie) response.headers.set("set-cookie", session.cookie);
  return response;
}

async function handleLoggedIn(
  route: string,
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  url: URL,
  session: Session,
): Promise<Response> {
  const { account } = session;
  if (route === "GET /api/session") return json({ account });
  if (route === "DELETE /api/account") return leave(request, env, session);
  if (route === "PUT /api/profile/public") return setPublic(request, env, session);
  if (route === "GET /api/public") return listPublic(env, account, url);
  if (route === "GET /api/public/people") return listPeople(env, account, url);
  const [, change, person] = route.match(/^(PUT|DELETE) \/api\/follows\/(\d{1,9})$/) ?? [];
  if (change) return (change === "PUT" ? follow : unfollow)(env, account, Number(person));
  const [, what, which] = route.match(/^GET \/api\/public\/(photo|picture)\/([\w-]{1,36})$/) ?? [];
  if (what === "photo") return readPhoto(env, Number(which));
  if (what === "picture") return readPublicPicture(env, which!);
  if (route === "GET /api/dreams") return dreams.listDreams(env, account, url);
  if (route === "DELETE /api/dreams") return dreams.deleteEverything(env, account);
  if (route === "GET /api/labels") return dreams.listLabels(env, account);
  if (route === "GET /api/profile") return readProfile(env, session);
  if (route === "PATCH /api/profile") return saveProfile(request, env, session);
  if (route === "PUT /api/profile/login") return changeLogin(request, env, session);
  if (route === "POST /api/passkeys/options") return passkeys.addOptions(request, env, url, session);
  if (route === "POST /api/passkeys") return passkeys.add(request, env, url, session);
  if (route.startsWith("DELETE /api/passkeys/")) return passkeys.remove(env, session, url.pathname.slice(14));
  if (route === "GET /api/patterns") return readPatterns(env, account, url);
  const [, month] = route.match(/^POST \/api\/recaps\/(\d{4}-\d{2})$/) ?? [];
  if (month) return writeRecap(request, env, account, month);
  if (route === "GET /api/reminder") return readPushKey(env);
  if (route === "PUT /api/reminder") return saveReminder(request, env, account, url);
  if (route === "DELETE /api/reminder") return deleteReminder(request, env, account);
  if (route === "POST /api/reminder/try") return tryReminder(request, env, account);
  if (route === "PUT /api/examples") return addExamples(request, env, account);
  if (route === "DELETE /api/examples") return removeExamples(env, account);
  if (route === "GET /api/settings") return readStorage(env, account);
  if (route === "PUT /api/settings") return saveSettings(request, env, account);

  const [, id, action, part] = url.pathname.match(DREAM_PATH) ?? [];
  if (id) {
    await dreams.requireOwnDream(env, account, id, !action && (request.method === "PUT" || request.method === "DELETE"));
    if (request.method === "PUT" && !action) return dreams.startUpload(request, env, account, id);
    if (request.method === "GET" && !action) return dreams.readDream(env, id);
    if (request.method === "PATCH" && !action) return dreams.editDream(request, env, id);
    if (request.method === "DELETE" && !action) return dreams.deleteDream(env, account, id);
    if (request.method === "PUT" && action === "answers") return dreams.saveAnswers(request, env, id);
    if (request.method === "PUT" && action === "star") return dreams.starDream(request, env, id);
    if (request.method === "PUT" && action === "public") return dreams.shareDream(request, env, id);
    if (request.method === "DELETE" && action === "recording") return dreams.deleteRecording(env, id);
    if (request.method === "GET" && action === "similar") return similarDreams(env, account, id);
    if (request.method === "GET" && action === "picture") return readPicture(env, id);
    if (request.method === "POST" && action === "picture") return drawPicture(env, ctx, id);
    if (request.method === "DELETE" && action === "picture") return deletePicture(env, id);
    if (request.method === "PUT" && part) return dreams.savePart(request, env, id, Number(part));
    if (request.method === "GET" && part) return dreams.readPart(env, id, Number(part));
    if (request.method === "POST" && action === "complete") return dreams.finishUpload(env, ctx, id);
    if (request.method === "POST" && action === "process") return processNow(env, ctx, id);
  }
  throw new HttpError(404, "Not found.");
}
