// One dream as a picture to send to somebody.

import type { Dream } from "../shared";
import * as api from "./api";
import { $, messageOf, toggleChip } from "./dom";
import { fileName, isoDay, saveFile } from "./files";
import { breakLines, drawCovering, drawLine, drawRound, isRightToLeft, loadImage, SANS, SERIF, toJpeg } from "./layout";
import { currentProfile } from "./profile";
import { show } from "./views";

const WIDTH = 1080;
const MARGIN = 84;
const COLUMN = WIDTH - 2 * MARGIN;
const LOWEST = 1080;
const HIGHEST = 1920;

const preview = $<HTMLImageElement>("card-preview");
const shareButton = $<HTMLButtonElement>("share-card");
const status = $("card-status");

interface Parts {
  text: boolean;
  picture: boolean;
  name: boolean;
}

$("close-card").addEventListener("click", () => show("dream"));

let drawing = 0;

export async function openCard(dream: Dream): Promise<void> {
  const profile = currentProfile();
  const parts: Parts = { text: dream.transcript !== "" && dream.transcript !== null, picture: dream.pictureBytes > 0, name: profile.name !== "" };
  const available = { ...parts };
  let picture: Promise<HTMLImageElement> | undefined;

  const redraw = async () => {
    const number = ++drawing;
    shareButton.disabled = true;
    status.textContent = "Drawing…";
    try {
      picture ??= parts.picture ? api.downloadPicture(dream.id).then(loadImage) : undefined;
      const canvas = drawCard(dream, parts, {
        picture: parts.picture ? await picture : undefined,
        avatar: await loadImage(profile.pictureUrl),
        name: profile.name,
      });
      const blob = await toJpeg(canvas, 0.92);
      if (number !== drawing) return;
      URL.revokeObjectURL(preview.src);
      preview.src = URL.createObjectURL(blob);
      const file = new File([blob], `${isoDay(new Date(dream.recordedAt))} ${fileName(dream.title ?? "A dream")}.jpg`, { type: "image/jpeg" });
      shareButton.onclick = () => void saveFile(file).catch((error) => (status.textContent = messageOf(error)));
      shareButton.disabled = false;
      status.textContent = "";
    } catch (error) {
      picture = undefined;
      if (number === drawing) status.textContent = messageOf(error);
    }
  };

  const labels: Record<keyof Parts, string> = { text: "Text", picture: "Picture", name: "Your name" };
  $("card-parts").replaceChildren(
    ...(Object.keys(labels) as (keyof Parts)[])
      .filter((part) => available[part])
      .map((part) =>
        toggleChip(labels[part], "chip small", parts[part], () => {
          parts[part] = !parts[part];
          void redraw();
          return parts[part];
        }),
      ),
  );
  preview.removeAttribute("src");
  preview.alt = `A card with “${dream.title ?? "Untitled dream"}”`;
  show("card");
  await redraw();
}

interface Drawn {
  picture?: HTMLImageElement;
  avatar: HTMLImageElement;
  name: string;
}

function drawCard(dream: Dream, parts: Parts, { picture, avatar, name }: Drawn): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = WIDTH;
  const context = canvas.getContext("2d")!;
  const measure = (font: string, text: string) => ((context.font = font), breakLines(context, text, COLUMN));

  const pictureHeight = picture ? 900 : 0;
  const titleFont = `600 72px ${SERIF}`;
  const title = measure(titleFont, dream.title ?? "Untitled dream").slice(0, 4);
  const head = pictureHeight + 84 + 60 + title.length * 88;
  const foot = 200;

  // The letters get smaller until the whole text fits. A very long one ends with three dots.
  let size = 46;
  let lines: string[] = [];
  let lineHeight = 0;
  if (parts.text) {
    for (; ; size -= 2) {
      lines = measure(`${size}px ${SERIF}`, dream.transcript!);
      lineHeight = Math.round(size * 1.5);
      const room = Math.floor((HIGHEST - head - foot - 30) / lineHeight);
      if (lines.length <= room) break;
      if (size > 34) continue;
      lines = lines.slice(0, room);
      lines[room - 1] = `${lines[room - 1]!.replace(/[\s.,;:!?…]*\S*$/u, "")} …`;
      break;
    }
  }
  const textFont = `${size}px ${SERIF}`;

  const content = head + (lines.length ? 30 + lines.length * lineHeight : 0) + foot;
  canvas.height = Math.min(HIGHEST, Math.max(LOWEST, content));
  drawNight(context, canvas.height);
  if (picture) drawCovering(context, picture, 0, 0, WIDTH, pictureHeight);

  context.textBaseline = "alphabetic";
  // Without a picture, a short dream stands in the middle rather than at the top.
  let y = pictureHeight + 84 + (picture ? 0 : Math.floor((canvas.height - content) / 2));
  const write = (text: string, font: string, color: string, height: number, rightToLeft = false) => {
    context.font = font;
    context.fillStyle = color;
    y += height;
    drawLine(context, text, MARGIN, COLUMN, y - height * 0.28, rightToLeft);
  };
  const day = new Date(dream.recordedAt).toLocaleDateString(undefined, { dateStyle: "long" });
  write(day, `34px ${SANS}`, "#9cb0cf", 60);
  for (const line of title) write(line, titleFont, "#eaf1fc", 88, isRightToLeft(dream.title ?? ""));
  y += 30;
  for (const line of lines) write(line, textFont, "#c6d2e6", lineHeight, isRightToLeft(dream.transcript!));

  const bottom = canvas.height - 84;
  if (parts.name) {
    drawRound(context, avatar, MARGIN, bottom - 72, 72);
    context.font = `600 34px ${SANS}`;
    context.fillStyle = "#c6d2e6";
    drawLine(context, `Dreamt by ${name}`, MARGIN + 96, COLUMN, bottom - 24, false);
  } else {
    context.font = `34px ${SANS}`;
    context.fillStyle = "#7d8ba3";
    drawLine(context, "Before It Fades", MARGIN, COLUMN, bottom - 24, false);
  }
  return canvas;
}

/** A dark blue sky with a few stars, always the same ones. */
function drawNight(context: CanvasRenderingContext2D, height: number): void {
  const sky = context.createLinearGradient(0, 0, 0, height);
  sky.addColorStop(0, "#16294d");
  sky.addColorStop(1, "#070b14");
  context.fillStyle = sky;
  context.fillRect(0, 0, WIDTH, height);
  let seed = 7;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  context.fillStyle = "#cfdcf2";
  for (let star = 0; star < 44; star++) {
    context.globalAlpha = 0.12 + random() * 0.35;
    context.beginPath();
    context.arc(random() * WIDTH, random() * height, 1.5 + random() * 2.5, 0, 2 * Math.PI);
    context.fill();
  }
  context.globalAlpha = 1;
}
