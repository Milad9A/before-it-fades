import { LABEL_KINDS, MAX_LABELS, tidyLabel, type DreamStatus, type Label } from "../shared";
import { HttpError } from "./http";

/** Checks labels that came from the app. */
export function readLabels(value: unknown): Label[] {
  if (!Array.isArray(value) || value.length > MAX_LABELS) throw new HttpError(400, "These tags can’t be saved.");
  return value.map((label) => {
    const name = typeof label?.name === "string" ? tidyLabel(label.name) : "";
    if (!name || !LABEL_KINDS.includes(label.kind)) throw new HttpError(400, "One of the tags can’t be saved.");
    return { kind: label.kind, name };
  });
}

/** Statements that add labels to a dream, as long as it exists and, if given, still has this status. */
export function addLabels(env: Env, id: string, labels: Label[], status?: DreamStatus): D1PreparedStatement[] {
  if (labels.length === 0) return [];
  const list = JSON.stringify(labels);
  return [
    env.TEXT_DB.prepare(
      `INSERT OR IGNORE INTO labels (account_id, kind, name)
       SELECT dreams.account_id, value ->> 'kind', value ->> 'name' FROM dreams, json_each(?2) WHERE dreams.id = ?1`,
    ).bind(id, list),
    env.TEXT_DB.prepare(
      `INSERT OR IGNORE INTO dream_labels (dream_id, label_id)
       SELECT dreams.id, labels.id FROM dreams, json_each(?2)
       JOIN labels ON labels.account_id = dreams.account_id AND labels.kind = value ->> 'kind' AND labels.name = value ->> 'name'
       WHERE dreams.id = ?1 AND (?3 IS NULL OR dreams.status = ?3)`,
    ).bind(id, list, status ?? null),
  ];
}

export const removeLabels = (env: Env, id: string, labels: Label[]): D1PreparedStatement[] =>
  labels.map(({ kind, name }) =>
    env.TEXT_DB.prepare(
      "DELETE FROM dream_labels WHERE dream_id = ? AND label_id IN (SELECT id FROM labels WHERE kind = ? AND name = ?)",
    ).bind(id, kind, name),
  );

export const removeUnusedLabels = (env: Env, account: number) =>
  env.TEXT_DB.prepare(
    "DELETE FROM labels WHERE account_id = ? AND NOT EXISTS (SELECT 1 FROM dream_labels WHERE label_id = labels.id)",
  ).bind(account);

/** Every label in a journal, the most used first. */
export async function allLabels(env: Env, account: number, limit = 300): Promise<Label[]> {
  const { results } = await env.TEXT_DB.prepare(
    `SELECT kind, name FROM labels JOIN dream_labels ON label_id = labels.id
     WHERE account_id = ? GROUP BY labels.id ORDER BY COUNT(*) DESC, name LIMIT ?`,
  )
    .bind(account, limit)
    .all<Label>();
  return results;
}
