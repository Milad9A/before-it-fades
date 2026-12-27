import { messageOf } from "./dom";

/** Opens the iPhone's share sheet, or downloads the file on a computer. Only works right after a tap. */
export async function saveFile(file: File): Promise<void> {
  if (navigator.maxTouchPoints > 0 && navigator.canShare?.({ files: [file] })) {
    await navigator.share({ files: [file] }).catch((error) => {
      if (error.name !== "AbortError") throw error;
    });
    return;
  }
  const link = document.createElement("a");
  link.href = URL.createObjectURL(file);
  link.download = file.name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}

type Build = (progress: (text: string) => void) => Promise<{ file: File; summary: string }>;

/** A button that makes a file. Saving it takes a second tap, because making it takes too long for the share sheet. */
export function makerButton(node: HTMLButtonElement, saveLabel: string, status: HTMLElement, build: Build) {
  const label = node.textContent;
  const reset = () => {
    node.disabled = false;
    node.textContent = label;
    node.onclick = () => void make();
  };
  const make = async () => {
    node.disabled = true;
    node.textContent = "One moment…";
    try {
      const { file, summary } = await build((text) => (status.textContent = text));
      status.textContent = summary;
      node.disabled = false;
      node.textContent = saveLabel;
      node.onclick = () => void saveFile(file).catch((error) => (status.textContent = messageOf(error)));
    } catch (error) {
      reset();
      status.textContent = `That didn’t work: ${messageOf(error)}`;
    }
  };
  reset();
  return { reset, isBusy: () => node.disabled };
}

const pad = (number: number) => String(number).padStart(2, "0");
export const isoDay = (date: Date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
export const isoTime = (date: Date) => `${pad(date.getHours())}${pad(date.getMinutes())}`;
/** Leaves out what file names can't have. */
export const fileName = (text: string) => text.replace(/[\\/:*?"<>|\p{Cc}]/gu, "").trim();
