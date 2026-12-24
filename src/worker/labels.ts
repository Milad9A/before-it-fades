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
  return labels.flatMap(({ kind, name }) => [
    env.TEXT_DB.prepare("INSERT OR IGNORE INTO labels (kind, name) VALUES (?, ?)").bind(kind, name),
    env.TEXT_DB.prepare(
      `INSERT OR IGNORE INTO dream_labels (dream_id, label_id)
       SELECT dreams.id, labels.id FROM dreams, labels
       WHERE dreams.id = ?1 AND labels.kind = ?2 AND labels.name = ?3 AND (?4 IS NULL OR dreams.status = ?4)`,
    ).bind(id, kind, name, status ?? null),
  ]);
}

export const removeLabels = (env: Env, id: string, labels: Label[]): D1PreparedStatement[] =>
  labels.map(({ kind, name }) =>
    env.TEXT_DB.prepare(
      "DELETE FROM dream_labels WHERE dream_id = ? AND label_id IN (SELECT id FROM labels WHERE kind = ? AND name = ?)",
    ).bind(id, kind, name),
  );

export const removeUnusedLabels = (env: Env) =>
  env.TEXT_DB.prepare("DELETE FROM labels WHERE id NOT IN (SELECT label_id FROM dream_labels)");

/** Every label in the journal, the most used first. */
export async function allLabels(env: Env, limit = 300): Promise<Label[]> {
  const { results } = await env.TEXT_DB.prepare(
    `SELECT kind, name FROM labels JOIN dream_labels ON label_id = labels.id
     GROUP BY labels.id ORDER BY COUNT(*) DESC, name LIMIT ?`,
  )
    .bind(limit)
    .all<Label>();
  return results;
}
