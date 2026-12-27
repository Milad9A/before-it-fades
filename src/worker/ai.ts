import { FEELINGS, MAX_TITLE, partCount, tidyLabel, WEIRD_THEMES, type Label, type LabelKind } from "../shared";
import { findDream, STALE_AFTER, toDream } from "./dreams";
import { json } from "./http";
import { addLabels, allLabels, removeUnusedLabels } from "./labels";
import { costOfAudio, costOfText, creditMessage, isOutOfCredit, spend } from "./limits";
import { deleteTemporary } from "./recordings";
import { TAGGING_MODEL, TRANSCRIPTION_MODEL } from "./settings";

/** Carries on with a dream from wherever it stopped. */
export async function processNow(env: Env, ctx: ExecutionContext, id: string): Promise<Response> {
  await findDream(env, id);
  const work = processDream(env, id);
  ctx.waitUntil(work); // carries on for a while if the app is closed
  await work;
  return json(toDream(await findDream(env, id)));
}

export async function processDream(env: Env, id: string): Promise<void> {
  await transcribe(env, id);
  await tag(env, id);
  await deleteTemporary(env).catch((error) => console.error("Deleting recordings failed", error)); // next time, then
}

// Each step first claims the dream by changing its status, so two requests never do the same work.
// It only writes its result if the status is still the same: an edit in the meantime wins.

async function transcribe(env: Env, id: string): Promise<void> {
  const now = Date.now();
  const claimed = await env.TEXT_DB.prepare(
    `UPDATE dreams SET status = 'transcribing', status_at = ?1, error = NULL, attempts = attempts + 1
     WHERE id = ?2 AND (status IN ('saved', 'failed')
       OR (status = 'transcribed' AND transcript = '' AND audio != 'deleted')
       OR (status = 'transcribing' AND status_at < ?3))
     RETURNING account_id, duration_ms, audio_bytes`,
  )
    .bind(now, id, now - STALE_AFTER)
    .first<{ account_id: number; duration_ms: number; audio_bytes: number }>();
  if (!claimed) return;

  try {
    await spend(env, claimed.account_id, costOfAudio(claimed.duration_ms, claimed.audio_bytes));
    const { results } = await env.RECORDINGS_DB.prepare(
      "SELECT data FROM recording_parts WHERE dream_id = ? AND part < ? ORDER BY part",
    )
      .bind(id, partCount(claimed.audio_bytes))
      .all<{ data: string }>();
    const output = await env.AI.run(TRANSCRIPTION_MODEL, {
      audio: results.map((row) => row.data).join(""),
      // Stops one misheard phrase from repeating through the rest of the text.
      condition_on_previous_text: false,
    });
    await env.TEXT_DB.prepare(
      `UPDATE dreams SET status = 'transcribed', status_at = ?, attempts = 0, transcript = ?, language = ?
       WHERE id = ? AND status = 'transcribing'`,
    )
      .bind(Date.now(), output.text.trim(), output.transcription_info?.language ?? null, id)
      .run();
  } catch (error) {
    await stepBack(env, id, "transcribing", "failed", error);
  }
}

async function tag(env: Env, id: string): Promise<void> {
  const now = Date.now();
  const claimed = await env.TEXT_DB.prepare(
    `UPDATE dreams SET status = 'tagging', status_at = ?1, error = NULL, attempts = attempts + 1
     WHERE id = ?2 AND transcript != '' AND (status = 'transcribed' OR (status = 'tagging' AND status_at < ?3))
     RETURNING account_id, transcript`,
  )
    .bind(now, id, now - STALE_AFTER)
    .first<{ account_id: number; transcript: string }>();
  if (!claimed) return;

  try {
    const suggestion = await suggest(env, claimed.account_id, claimed.transcript);
    // The feeling you picked yourself counts more than the one the AI guesses.
    const { labels: current } = toDream(await findDream(env, id));
    const hasFeeling = current.some(({ kind }) => kind === "feeling");
    const labels = suggestion.labels.filter(({ kind }) => !(kind === "feeling" && hasFeeling));
    await env.TEXT_DB.batch([
      ...addLabels(env, id, labels, "tagging"),
      env.TEXT_DB.prepare(
        `UPDATE dreams SET status = 'tagged', status_at = ?, attempts = 0, title = COALESCE(title, ?)
         WHERE id = ? AND status = 'tagging'`,
      ).bind(Date.now(), suggestion.title, id),
      removeUnusedLabels(env, claimed.account_id), // in case the dream was deleted or edited in the meantime
    ]);
  } catch (error) {
    await stepBack(env, id, "tagging", "transcribed", error);
  }
}

async function stepBack(env: Env, id: string, from: string, to: string, error: unknown): Promise<void> {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`Error while ${from}`, message);
  // Running out of the daily allowance isn't the dream's fault, so it doesn't count as an attempt.
  const outOfCredit = isOutOfCredit(error);
  await env.TEXT_DB.prepare(
    "UPDATE dreams SET status = ?, status_at = ?, error = ?, attempts = attempts - ? WHERE id = ? AND status = ?",
  )
    .bind(
      to,
      Date.now(),
      outOfCredit ? creditMessage(error) : message.slice(0, 200),
      outOfCredit ? 1 : 0,
      id,
      from,
    )
    .run();
}

// ---- Title and tags ----

const FIELDS: [field: string, kind: LabelKind, most: number, meaning: string][] = [
  ["people", "person", 6, "people who appear, named the way the dreamer names them (Anna, Mother, Old teacher); never the dreamer"],
  ["places", "place", 4, "where it happens (Childhood home, Beach, Berlin)"],
  ["feelings", "feeling", 2, `how the dreamer felt, only from this list: ${FEELINGS.join(", ")}`],
  ["themes", "theme", 3, "what the dream is about (Flying, Being chased, Exams)"],
  ["objects", "object", 3, "objects or animals that matter in the story"],
  ["events", "event", 2, "notable events (Wedding, Plane crash)"],
];

const strings = { type: "array", items: { type: "string" } };
const RESPONSE_SCHEMA = {
  type: "object",
  properties: { title: { type: "string" }, ...Object.fromEntries(FIELDS.map(([field]) => [field, strings])) },
  required: ["title", ...FIELDS.map(([field]) => field)],
  additionalProperties: false,
};

async function suggest(env: Env, account: number, transcript: string): Promise<{ title: string; labels: Label[] }> {
  const known = [...(await allLabels(env, account, 100)), ...WEIRD_THEMES.map((name): Label => ({ kind: "theme", name }))];
  const instructions = [
    "You file dreams in a private dream journal. The user message is the transcript of a spoken dream.",
    "Answer with one JSON object and nothing else. Its fields:",
    "- title: string, two to six vivid words in the same language as the transcript, without quotes or the word “dream”",
    ...FIELDS.map(([field, , most, meaning]) => `- ${field}: array of up to ${most} strings, ${meaning}`),
    "Names of people and places stay in the transcript’s language. Themes, objects and events are always in English, one or two words each.",
    "Only use what the transcript really says. Leave an array empty rather than guess.",
    "These names are already in the journal. Use exactly the same name when you mean the same thing:",
    ...FIELDS.map(([field, kind]) => {
      const names = known.filter((label) => label.kind === kind).map(({ name }) => name);
      return names.length ? `${field}: ${names.slice(0, 40).join(", ")}` : "";
    }).filter(Boolean),
  ].join("\n");

  const question = { model: TAGGING_MODEL, instructions, message: transcript.slice(0, 20_000), schema: RESPONSE_SCHEMA } as const;
  return askForJson(env, account, question, readSuggestion);
}

interface Question {
  model: typeof TAGGING_MODEL;
  instructions: string;
  message: string;
  schema: object;
}

/** Asks a model for a JSON object. It isn't guaranteed to follow the schema, so `read` has to check every field. */
export async function askForJson<T>(env: Env, account: number, question: Question, read: (data: Record<string, unknown>) => T): Promise<T> {
  const { model, instructions, message, schema } = question;
  const ask = async (withSchema: boolean) => {
    await spend(env, account, costOfText(instructions.length + message.length));
    const output = await env.AI.run(model, {
      messages: [
        { role: "system", content: instructions },
        { role: "user", content: message },
      ],
      ...(withSchema && {
        response_format: { type: "json_schema", json_schema: { name: "answer", schema: { ...schema } } },
      }),
      chat_template_kwargs: { enable_thinking: false },
      max_completion_tokens: 600,
      temperature: 0.3,
    });
    const text = String(output.choices[0]?.message.content ?? "");
    let data: Record<string, unknown>;
    try {
      data = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));
    } catch {
      throw new Error("The AI’s answer was unreadable.");
    }
    return read(data);
  };
  try {
    return await ask(true);
  } catch (error) {
    if (isOutOfCredit(error)) throw error;
    // Cloudflare's list of models with JSON mode doesn't include this one. The instructions ask for JSON as well.
    console.warn("Asking with a schema failed, trying without", error);
    return ask(false);
  }
}

function readSuggestion(data: Record<string, unknown>): { title: string; labels: Label[] } {
  const title = typeof data.title === "string" ? data.title.replace(/\s+/g, " ").trim().slice(0, MAX_TITLE) : "";
  if (!title) throw new Error("The AI didn’t suggest a title.");

  const labels = FIELDS.flatMap(([field, kind, most]) => {
    const values = Array.isArray(data[field]) ? data[field] : [];
    return values
      .filter((value): value is string => typeof value === "string")
      .map((value): Label => ({ kind, name: tidyLabel(value) }))
      .filter(({ name }) => name && (kind !== "feeling" || FEELINGS.includes(name)))
      .slice(0, most);
  });
  return { title, labels };
}
