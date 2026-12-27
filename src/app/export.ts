// Everything in a zip: the recordings and pictures, a text file to read and a JSON file for other apps.

import { MAX_VIVIDNESS, type Dream, type LabelKind } from "../shared";
import * as api from "./api";
import { formatDate, formatSize } from "./dom";
import { fileName, isoDay, isoTime } from "./files";
import { listWaiting } from "./sync";
import { Zip } from "./zip";

export async function buildExport(progress: (text: string) => void): Promise<{ file: File; summary: string }> {
  progress("Collecting your dreams…");
  const dreams = await api.listAllDreams();

  const zip = new Zip();
  const entries: object[] = [];
  const texts: string[] = [];
  let missing = 0;
  for (const [index, dream] of dreams.entries()) {
    progress(`Recording ${index + 1} of ${dreams.length}…`);
    const recorded = new Date(dream.recordedAt);
    let recording: string | null = `recordings/${baseName(dream)}.${/mp4/.test(dream.audioType) ? "m4a" : /webm/.test(dream.audioType) ? "webm" : "audio"}`;
    try {
      if (dream.audioParts === 0) throw new api.ApiError(404, "This recording was deleted.");
      await zip.add(recording, await api.downloadAudio(dream), recorded);
    } catch (error) {
      // Without its recording, a dream's text is still worth exporting. Any other problem stops the export.
      if (!(error instanceof api.ApiError && error.status === 404)) throw error;
      recording = null;
      missing++;
    }
    let picture: string | null = null;
    if (dream.pictureBytes) {
      const image = await api.downloadPicture(dream.id);
      picture = `pictures/${baseName(dream)}.${image.type === "image/png" ? "png" : "jpg"}`;
      await zip.add(picture, image, recorded);
    }
    const { id, title, transcript, labels, vividness, lucid, starred, durationMs } = dream;
    const recordedAt = recorded.toISOString();
    entries.push({ id, recordedAt, durationMs, title, transcript, labels, vividness, lucid, starred, recording, picture });
    texts.push(readable(dream));
  }
  const now = new Date();
  const { recaps } = await api.readPatterns(now.getTime());
  texts.push(...recaps.map(({ month, text }) => `Recap of ${month}\n\n${text}`));
  const everything = { exportedAt: now.toISOString(), dreams: entries, recaps };
  await zip.add("dreams.txt", new Blob([texts.join("\n\n———\n\n")]), now);
  await zip.add("dreams.json", new Blob([JSON.stringify(everything, null, 2)]), now);

  const file = new File([zip.finish()], `before-it-fades-${isoDay(now)}.zip`, { type: "application/zip" });
  const notes = [`${dreams.length} ${dreams.length === 1 ? "dream" : "dreams"}, ${formatSize(file.size)}.`];
  if (missing) notes.push(`${missing} without a recording.`);
  const waiting = (await listWaiting()).length;
  if (waiting) notes.push(`Not included: ${waiting} still waiting to upload.`);
  return { file, summary: notes.join(" ") };
}

function readable(dream: Dream): string {
  const names = (...kinds: LabelKind[]) =>
    dream.labels.filter(({ kind }) => kinds.includes(kind)).map(({ name }) => name).join(", ");
  const lines = [
    ["People", names("person")],
    ["Places", names("place")],
    ["Feelings", names("feeling")],
    ["Tags", names("theme", "object", "event")],
    ["Vividness", dream.vividness && `${dream.vividness} of ${MAX_VIVIDNESS}`],
    ["Lucid", dream.lucid && "yes"],
    ["Starred", dream.starred && "yes"],
  ].filter(([, value]) => value).map(([heading, value]) => `${heading}: ${value}`);
  const head = [dream.title ?? "Untitled dream", `${new Date(dream.recordedAt).getFullYear()} · ${formatDate(dream.recordedAt)}`];
  return [head.join("\n"), dream.transcript || "(no text)", lines.join("\n")].filter(Boolean).join("\n\n");
}

function baseName(dream: Dream): string {
  const date = new Date(dream.recordedAt);
  const title = fileName(dream.title ?? "Untitled dream");
  // The start of the id keeps two dreams from the same minute apart.
  return `${isoDay(date)} ${isoTime(date)} ${title} ${dream.id.slice(0, 4)}`;
}
