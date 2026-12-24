import type { Dream, LabelKind } from "../shared";
import * as api from "./api";
import { $, formatDate, formatSize, messageOf } from "./dom";
import { listWaiting } from "./sync";
import { onShow, setKnown, show } from "./views";
import { Zip } from "./zip";

const exportButton = $<HTMLButtonElement>("export");
const status = $("settings-status");

$("close-settings").addEventListener("click", () => show("journal"));

$("logout").addEventListener("click", async () => {
  try {
    await api.logout();
    setKnown(false);
    location.reload();
  } catch (error) {
    status.textContent = messageOf(error);
  }
});

// ---- Export: a zip with every recording, a text file to read and a JSON file for other apps ----

function resetExport(): void {
  exportButton.disabled = false;
  exportButton.textContent = "Export everything";
  exportButton.onclick = () => void prepareExport();
}

onShow("settings", () => {
  if (!exportButton.disabled) {
    resetExport();
    status.textContent = "";
  }
});

async function prepareExport(): Promise<void> {
  exportButton.disabled = true;
  exportButton.textContent = "Exporting…";
  try {
    const { file, summary } = await buildExport((text) => (status.textContent = text));
    status.textContent = summary;
    // iOS only opens the share sheet right after a tap, so saving needs its own one.
    exportButton.disabled = false;
    exportButton.textContent = "Save the file";
    exportButton.onclick = () => void saveFile(file);
  } catch (error) {
    resetExport();
    status.textContent = `The export didn’t work: ${messageOf(error)}`;
  }
}

async function saveFile(file: File): Promise<void> {
  if (navigator.maxTouchPoints > 0 && navigator.canShare?.({ files: [file] })) {
    await navigator.share({ files: [file] }).catch((error) => {
      if (error.name !== "AbortError") status.textContent = messageOf(error);
    });
    return;
  }
  const link = document.createElement("a");
  link.href = URL.createObjectURL(file);
  link.download = file.name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}

async function buildExport(progress: (text: string) => void): Promise<{ file: File; summary: string }> {
  progress("Collecting your dreams…");
  const dreams: Dream[] = [];
  for (let more = true; more; ) {
    const page = await api.listDreams({}, dreams.at(-1)?.recordedAt);
    dreams.push(...page.dreams);
    more = page.more;
  }

  const zip = new Zip();
  const entries: object[] = [];
  const texts: string[] = [];
  let missing = 0;
  for (const [index, dream] of dreams.entries()) {
    progress(`Recording ${index + 1} of ${dreams.length}…`);
    const recorded = new Date(dream.recordedAt);
    let recording: string | null = `recordings/${fileName(dream)}`;
    try {
      await zip.add(recording, await api.downloadAudio(dream), recorded);
    } catch (error) {
      // Without its recording, a dream's text is still worth exporting. Any other problem stops the export.
      if (!(error instanceof api.ApiError && error.status === 404)) throw error;
      recording = null;
      missing++;
    }
    const { id, title, transcript, labels, durationMs } = dream;
    entries.push({ id, recordedAt: recorded.toISOString(), durationMs, title, transcript, labels, recording });
    texts.push(readable(dream));
  }
  const now = new Date();
  await zip.add("dreams.txt", new Blob([texts.join("\n\n———\n\n")]), now);
  await zip.add("dreams.json", new Blob([JSON.stringify({ exportedAt: now.toISOString(), dreams: entries }, null, 2)]), now);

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
  ].filter(([, value]) => value).map(([heading, value]) => `${heading}: ${value}`);
  const head = [dream.title ?? "Untitled dream", `${new Date(dream.recordedAt).getFullYear()} · ${formatDate(dream.recordedAt)}`];
  return [head.join("\n"), dream.transcript || "(no text)", lines.join("\n")].filter(Boolean).join("\n\n");
}

const pad = (number: number) => String(number).padStart(2, "0");
const isoDay = (date: Date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

function fileName(dream: Dream): string {
  const date = new Date(dream.recordedAt);
  const title = (dream.title ?? "Untitled dream").replace(/[\\/:*?"<>|\p{Cc}]/gu, "").trim();
  const extension = /mp4/.test(dream.audioType) ? "m4a" : /webm/.test(dream.audioType) ? "webm" : "audio";
  // The start of the id keeps two dreams from the same minute apart.
  return `${isoDay(date)} ${pad(date.getHours())}${pad(date.getMinutes())} ${title} ${dream.id.slice(0, 4)}.${extension}`;
}
