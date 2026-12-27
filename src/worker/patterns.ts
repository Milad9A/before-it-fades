// The raw material for the patterns. The phone does the counting, because only it knows your time zone.

import { MIN_RECAP_DREAMS, type PatternData, type Recap } from "../shared";
import { askForJson } from "./ai";
import { HttpError, json, readJson } from "./http";
import { creditMessage, isOutOfCredit } from "./limits";
import { RECAP_MODEL } from "./settings";

const DAY = 86_400_000;
const MOST_DREAMS = 1000;
/** Keeps a month of long dreams within what the AI, and the free allowance, can take. */
const MOST_RECAP_DREAMS = 60;
const RECAP_TEXT_LENGTH = 700;

export async function readPatterns(env: Env, account: number, url: URL): Promise<Response> {
  const since = Number(url.searchParams.get("since")) || 0;
  const [dreams, labels, recaps, first] = await env.TEXT_DB.batch<Record<string, unknown>>([
    env.TEXT_DB.prepare(
      `SELECT id, recorded_at, title, COALESCE(transcript, '') != '' AS has_text, lucid, vividness,
         (SELECT GROUP_CONCAT(label_id) FROM dream_labels WHERE dream_id = dreams.id) AS labels
       FROM dreams WHERE account_id = ? AND status != 'uploading' AND recorded_at >= ? ORDER BY recorded_at DESC LIMIT ?`,
    ).bind(account, since, MOST_DREAMS),
    env.TEXT_DB.prepare("SELECT id, kind, name FROM labels WHERE account_id = ?").bind(account),
    env.TEXT_DB.prepare("SELECT * FROM recaps WHERE account_id = ? ORDER BY month").bind(account),
    env.TEXT_DB.prepare("SELECT MIN(recorded_at) AS at FROM dreams WHERE account_id = ?").bind(account),
  ]);
  return json({
    firstAt: first!.results[0]!.at as number | null,
    dreams: (dreams!.results as unknown as PatternRow[]).reverse().map((row) => ({
      id: row.id,
      recordedAt: row.recorded_at,
      title: row.title,
      hasText: row.has_text === 1,
      lucid: row.lucid === 1,
      vividness: row.vividness,
      labels: row.labels?.split(",").map(Number) ?? [],
    })),
    labels: labels!.results as unknown as PatternData["labels"],
    recaps: (recaps!.results as unknown as RecapRow[]).map(toRecap),
  } satisfies PatternData);
}

interface PatternRow {
  id: string;
  recorded_at: number;
  title: string | null;
  has_text: number;
  lucid: number;
  vividness: number | null;
  labels: string | null;
}

interface RecapRow {
  month: string;
  to_at: number;
  created_at: number;
  dreams: number;
  text: string;
  strangest_id: string;
  why: string;
}

const toRecap = ({ month, to_at, created_at, dreams, text, strangest_id, why }: RecapRow): Recap =>
  ({ month, text, strangestId: strangest_id, why, dreams, complete: created_at >= to_at });

const INSTRUCTIONS = [
  "You write the monthly recap of a private dream journal. The user message lists the dreams of one month, each with a number.",
  "Answer with one JSON object and nothing else. Its fields:",
  "- recap: string, two or three warm and playful sentences about what stood out this month, speaking to the dreamer as “you”",
  "- strangest: the number of the strangest dream",
  "- why: string, one short sentence that says what makes that dream so strange",
  "Write in the language that most of the dreams are told in.",
  "Only mention what the dreams really say. Don’t explain what they might mean, and don’t give advice.",
].join("\n");

const SCHEMA = {
  type: "object",
  properties: { recap: { type: "string" }, strangest: { type: "integer" }, why: { type: "string" } },
  required: ["recap", "strangest", "why"],
  additionalProperties: false,
};

/** Writes the recap of a month, or writes it again. The phone says when the month starts and ends in its time zone. */
export async function writeRecap(request: Request, env: Env, account: number, month: string): Promise<Response> {
  const { from, to } = await readJson<{ from: number; to: number }>(request);
  if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || to! <= from! || to! - from! > 32 * DAY) {
    throw new HttpError(400, "This isn’t a month.");
  }
  const { results: dreams } = await env.TEXT_DB.prepare(
    `SELECT id, title, SUBSTR(transcript, 1, ?) AS text FROM dreams
     WHERE account_id = ? AND recorded_at >= ? AND recorded_at < ? AND transcript != '' ORDER BY recorded_at LIMIT ?`,
  )
    .bind(RECAP_TEXT_LENGTH, account, from, to, MOST_RECAP_DREAMS)
    .all<{ id: string; title: string | null; text: string }>();
  if (dreams.length < MIN_RECAP_DREAMS) {
    throw new HttpError(409, `A recap needs at least ${MIN_RECAP_DREAMS} dreams with a text.`);
  }

  const message = dreams.map(({ title, text }, index) => `${index + 1}. ${title ?? "Untitled"}\n${text}`).join("\n\n");
  const question = { model: RECAP_MODEL, instructions: INSTRUCTIONS, message, schema: SCHEMA } as const;
  const answer = await askForJson(env, account, question, (data) => {
    const sentence = (value: unknown, most: number) =>
      typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, most) : "";
    const text = sentence(data.recap, 800);
    if (!text) throw new Error("The AI didn’t write a recap.");
    // A number that doesn't exist only costs the strangest dream, not the whole recap.
    return { text, strangestId: dreams[Number(data.strangest) - 1]?.id ?? "", why: sentence(data.why, 300) };
  }).catch((error) => {
    console.error("Error while writing a recap", error);
    throw new HttpError(503, isOutOfCredit(error) ? creditMessage(error) : "The AI couldn’t write the recap. Please try again later.");
  });

  const row = await env.TEXT_DB.prepare(
    `INSERT OR REPLACE INTO recaps (account_id, month, from_at, to_at, created_at, dreams, text, strangest_id, why)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
  )
    .bind(account, month, from, to, Date.now(), dreams.length, answer.text, answer.strangestId, answer.why)
    .first<RecapRow>();
  return json(toRecap(row!));
}
