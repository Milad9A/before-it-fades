// A picture of a dream, drawn when you ask for it. First one model describes a scene, then another one paints it.

import { askForJson } from "./ai";
import { findDream, toDream } from "./dreams";
import { HttpError, json } from "./http";
import { COST_OF_PICTURE, creditMessage, isOutOfCredit, spend } from "./limits";
import { hasRoomFor } from "./recordings";
import { PICTURE_MODEL, SCENE_MODEL } from "./settings";

const STYLE =
  "Dreamlike gouache painting, soft grain, deep midnight blues with a few warm lights, moody and quiet, no text, no letters.";
/** A database row holds 2 MB. */
const MOST_BYTES = 1_900_000;

const INSTRUCTIONS = [
  "You describe pictures to a painter. The user message is a dream that somebody told, in any language.",
  "Answer with one JSON object and nothing else. Its only field:",
  "- scene: string in English, 30 to 60 words, the one moment of the dream that makes the most striking picture",
  "Describe only what can be seen: the place, the light, the figures, what they do, and the strange detail that makes it a dream.",
  "Call people by what they are (an old woman, two friends, a child), never by name, even if they are famous.",
  "Keep it gentle whatever the dream says: everybody is dressed, and nobody is hurt.",
].join("\n");

const SCHEMA = {
  type: "object",
  properties: { scene: { type: "string" } },
  required: ["scene"],
  additionalProperties: false,
};

export async function drawPicture(env: Env, ctx: ExecutionContext, id: string): Promise<Response> {
  const { transcript, account_id: account } = await findDream(env, id);
  if (!transcript) throw new HttpError(409, "A picture is drawn from the text, and this dream has none yet.");
  const work = draw(env, account, id, transcript);
  ctx.waitUntil(work.catch(() => {})); // carries on for a while if the app is closed
  await work;
  return json(toDream(await findDream(env, id)));
}

async function draw(env: Env, account: number, id: string, transcript: string): Promise<void> {
  let picture: string;
  try {
    const question = { model: SCENE_MODEL, instructions: INSTRUCTIONS, message: transcript.slice(0, 8000), schema: SCHEMA } as const;
    const scene = await askForJson(env, account, question, ({ scene }) => {
      if (typeof scene !== "string" || !scene.trim()) throw new Error("The AI didn’t describe a scene.");
      return scene.replace(/\s+/g, " ").trim().slice(0, 1200);
    });
    await spend(env, account, COST_OF_PICTURE);
    picture = (await env.AI.run(PICTURE_MODEL, { prompt: `${scene} ${STYLE}`, steps: 4 })).image ?? "";
    if (!picture || picture.length > MOST_BYTES) throw new Error(`The picture has ${picture.length} bytes.`);
  } catch (error) {
    console.error("Error while drawing", error);
    throw new HttpError(503, isOutOfCredit(error) ? creditMessage(error) : "The AI couldn’t draw this dream. Please try again later.");
  }
  // A recording is never deleted for a picture.
  if (!(await hasRoomFor(env, account, picture.length))) throw new HttpError(507, "The storage is full, so there is no room for a picture.");

  await env.RECORDINGS_DB.prepare("INSERT OR REPLACE INTO pictures (dream_id, data) VALUES (?, ?)").bind(id, picture).run();
  const { meta } = await env.TEXT_DB.prepare("UPDATE dreams SET picture_bytes = ? WHERE id = ?").bind(picture.length, id).run();
  if (meta.changes === 0) await erase(env, id); // the dream was deleted in the meantime
}

const erase = (env: Env, id: string) => env.RECORDINGS_DB.prepare("DELETE FROM pictures WHERE dream_id = ?").bind(id).run();

/** The picture as base64 text, the way it is stored. */
export async function readPicture(env: Env, id: string): Promise<Response> {
  const data = await env.RECORDINGS_DB.prepare("SELECT data FROM pictures WHERE dream_id = ?").bind(id).first<string>("data");
  if (!data) throw new HttpError(404, "This dream has no picture.");
  return new Response(data, {
    headers: { "content-type": "text/plain", "cache-control": "no-store", "x-content-type-options": "nosniff" },
  });
}

export async function deletePicture(env: Env, id: string): Promise<Response> {
  await findDream(env, id);
  await erase(env, id);
  await env.TEXT_DB.prepare("UPDATE dreams SET picture_bytes = 0 WHERE id = ?").bind(id).run();
  return json(toDream(await findDream(env, id)));
}
