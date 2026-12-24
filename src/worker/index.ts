import { processNow } from "./ai";
import * as auth from "./auth";
import * as dreams from "./dreams";
import { HttpError, json } from "./http";
import { readPatterns, writeRecap } from "./patterns";
import { deletePicture, drawPicture, readPicture } from "./pictures";
import { readStorage, saveSettings } from "./recordings";
import { ensureSchema } from "./schema";
import { similarDreams } from "./similar";

const DREAM_PATH = /^\/api\/dreams\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(?:\/(complete|process|answers|star|recording|picture|similar|parts\/(\d{1,3})))?$/;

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
    case "POST /api/register/options":
      return auth.registerOptions(request, env, url);
    case "POST /api/register/verify":
      return auth.registerVerify(request, env, url);
    case "POST /api/login/options":
      return auth.loginOptions(env, url);
    case "POST /api/login/verify":
      return auth.loginVerify(request, env, url);
    case "POST /api/logout":
      return auth.logout(request, env);
  }

  // Everything below needs a login.
  const cookie = await auth.requireSession(request, env);
  const response = await handleLoggedIn(route, request, env, ctx, url);
  if (cookie) response.headers.set("set-cookie", cookie);
  return response;
}

async function handleLoggedIn(
  route: string,
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  url: URL,
): Promise<Response> {
  if (route === "GET /api/session") return json({ loggedIn: true });
  if (route === "GET /api/dreams") return dreams.listDreams(env, url);
  if (route === "DELETE /api/dreams") return dreams.deleteEverything(env);
  if (route === "GET /api/labels") return dreams.listLabels(env);
  if (route === "GET /api/passkeys") return auth.listPasskeys(request, env);
  if (route.startsWith("DELETE /api/passkeys/")) return auth.removePasskey(request, env, url.pathname.slice(14));
  if (route === "GET /api/patterns") return readPatterns(env, url);
  const [, month] = route.match(/^POST \/api\/recaps\/(\d{4}-\d{2})$/) ?? [];
  if (month) return writeRecap(request, env, month);
  if (route === "GET /api/settings") return readStorage(env);
  if (route === "PUT /api/settings") return saveSettings(request, env);

  const [, id, action, part] = url.pathname.match(DREAM_PATH) ?? [];
  if (id) {
    if (request.method === "PUT" && !action) return dreams.startUpload(request, env, id);
    if (request.method === "GET" && !action) return dreams.readDream(env, id);
    if (request.method === "PATCH" && !action) return dreams.editDream(request, env, id);
    if (request.method === "DELETE" && !action) return dreams.deleteDream(env, id);
    if (request.method === "PUT" && action === "answers") return dreams.saveAnswers(request, env, id);
    if (request.method === "PUT" && action === "star") return dreams.starDream(request, env, id);
    if (request.method === "DELETE" && action === "recording") return dreams.deleteRecording(env, id);
    if (request.method === "GET" && action === "similar") return similarDreams(env, id);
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
