// Finds dreams that are about the same thing, even when the words or the language differ.
// An AI model turns each text into a list of numbers (a vector). Similar texts get similar numbers.

import type { SimilarDream } from "../shared";
import { HttpError, json } from "./http";
import { costOfText, creditMessage, isOutOfCredit, spend } from "./limits";
import { SIMILARITY_MODEL } from "./settings";

/** Shorter vectors than the model's 768 numbers, so comparing with every dream stays well within 10 ms of CPU. */
const DIMENSIONS = 256;
const TASK = "task: sentence similarity | query: ";
const TEXT_LENGTH = 4000;
/** How many texts one request turns into vectors. If there are more, the app asks again. */
const BATCH = 20;
const MOST_COMPARED = 1000;
const MOST_SHOWN = 3;

/** With fewer dreams there is no telling what stands out. */
const MIN_OTHERS = 6;
/** How far above the average a dream has to be, in standard deviations. */
const STANDS_OUT = 1.2;

export async function similarDreams(env: Env, account: number, id: string): Promise<Response> {
  const more = await addMissingVectors(env, account, id);
  if (more) return json({ dreams: [], more });

  const { results } = await env.TEXT_DB.prepare(
    `SELECT id, recorded_at, title, vector FROM dream_vectors JOIN dreams ON dreams.id = dream_id
     WHERE account_id = ? ORDER BY dream_id = ? DESC, recorded_at DESC LIMIT ?`,
  )
    .bind(account, id, MOST_COMPARED)
    .all<{ id: string; recorded_at: number; title: string | null; vector: string }>();
  const [dream, ...others] = results;
  if (dream?.id !== id || others.length < MIN_OTHERS) return json({ dreams: [], more });

  const vector = unpack(dream.vector);
  const scores = others.map((other) => similarity(vector, unpack(other.vector)));
  const average = scores.reduce((sum, score) => sum + score, 0) / scores.length;
  const deviation = Math.sqrt(scores.reduce((sum, score) => sum + (score - average) ** 2, 0) / scores.length);
  const dreams = others
    .map(({ id, recorded_at, title }, index) => ({ id, recordedAt: recorded_at, title, score: scores[index]! }))
    .filter(({ score }) => score > average + STANDS_OUT * deviation)
    .sort((a, b) => b.score - a.score)
    .slice(0, MOST_SHOWN)
    .map(({ id, recordedAt, title }): SimilarDream => ({ id, recordedAt, title }));
  return json({ dreams, more });
}

/** Returns whether there are still texts without a vector. The dream that is being looked at goes first. */
async function addMissingVectors(env: Env, account: number, id: string): Promise<boolean> {
  const { results } = await env.TEXT_DB.prepare(
    `SELECT id, SUBSTR(transcript, 1, ?) AS text FROM dreams
     WHERE account_id = ? AND transcript != '' AND NOT EXISTS (SELECT 1 FROM dream_vectors WHERE dream_id = dreams.id)
     ORDER BY id = ? DESC, recorded_at DESC LIMIT ?`,
  )
    .bind(TEXT_LENGTH, account, id, BATCH + 1)
    .all<{ id: string; text: string }>();
  const missing = results.slice(0, BATCH);
  if (missing.length === 0) return false;

  let vectors: string[];
  try {
    await spend(env, account, costOfText(0));
    const output = await env.AI.run(SIMILARITY_MODEL, {
      input: missing.map(({ text }) => TASK + text),
      dimensions: DIMENSIONS,
    });
    vectors = (output.data as { embedding: number[] }[]).map(({ embedding }) => pack(embedding));
    if (vectors.length !== missing.length) throw new Error(`Got ${vectors.length} vectors for ${missing.length} texts.`);
  } catch (error) {
    console.error("Error while comparing dreams", error);
    throw new HttpError(503, isOutOfCredit(error) ? creditMessage(error) : "The AI couldn’t compare your dreams.");
  }
  // Only if the text is still the same. It could have been edited in the meantime.
  const insert = env.TEXT_DB.prepare(
    "INSERT OR REPLACE INTO dream_vectors (dream_id, vector) SELECT id, ? FROM dreams WHERE id = ? AND SUBSTR(transcript, 1, ?) = ?",
  );
  await env.TEXT_DB.batch(missing.map(({ id, text }, index) => insert.bind(vectors[index]!, id, TEXT_LENGTH, text)));
  return results.length > BATCH;
}

/** One byte per number is precise enough, and small. */
function pack(vector: number[]): string {
  if (vector.length !== DIMENSIONS) throw new Error(`A vector has ${vector.length} numbers.`);
  const largest = Math.max(...vector.map(Math.abs)) || 1;
  return btoa(String.fromCharCode(...vector.map((value) => Math.round((value / largest) * 127) & 255)));
}

function unpack(packed: string): Int8Array {
  const bytes = atob(packed);
  const vector = new Int8Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) vector[i] = bytes.charCodeAt(i);
  return vector;
}

/** The cosine of the angle between two vectors: 1 means the same direction. */
function similarity(a: Int8Array, b: Int8Array): number {
  let product = 0;
  let lengthA = 0;
  let lengthB = 0;
  for (let i = 0; i < a.length; i++) {
    product += a[i]! * b[i]!;
    lengthA += a[i]! * a[i]!;
    lengthB += b[i]! * b[i]!;
  }
  return product / Math.sqrt(lengthA * lengthB || 1);
}
