// All dreams as a PDF, from the first one to the last, like a book.

import type { Dream } from "../shared";
import * as api from "./api";
import { formatDate, formatSize } from "./dom";
import { isoDay } from "./files";
import { breakLines, drawCovering, drawLine, drawRound, isRightToLeft, loadImage, SANS, SERIF, toJpeg } from "./layout";
import { Pdf, type PdfImage, type PdfLine } from "./pdf";
import { currentProfile } from "./profile";

/** Half a sheet of A4, in points and in pixels. The width in pixels has to be even. */
const PAPER = { width: 419.53, height: 595.28 };
const PIXELS = { width: 1240, height: 1760 };
const POINT = PAPER.width / PIXELS.width;
const LEFT = 160;
const COLUMN = PIXELS.width - 2 * LEFT;
const TOP = 170;
const BOTTOM = PIXELS.height - 200;
const PICTURE = 700;

interface Style {
  font: string;
  size: number;
  /** From one line to the next, and before the first one. */
  line: number;
  before?: number;
  gray?: boolean;
  centered?: boolean;
}

const TEXT: Style = { font: SERIF, size: 34, line: 52, before: 14 };
const TITLE: Style = { font: `600 {} ${SERIF}`, size: 48, line: 60, before: 4 };
const SMALL: Style = { font: SANS, size: 25, line: 38, gray: true };
const MONTH: Style = { font: `600 {} ${SERIF}`, size: 72, line: 90 };

class Book {
  private readonly pdf = new Pdf(PAPER.width, PAPER.height);
  private readonly canvas = document.createElement("canvas");
  private readonly context: CanvasRenderingContext2D;
  private lines: PdfLine[] = [];
  private images: PdfImage[] = [];
  private number = 0;
  private y = TOP;

  constructor() {
    Object.assign(this.canvas, PIXELS);
    this.context = this.canvas.getContext("2d", { willReadFrequently: true })!;
    this.clear();
  }

  private clear(): void {
    this.context.fillStyle = "#fff";
    this.context.fillRect(0, 0, PIXELS.width, PIXELS.height);
    this.lines = [];
    this.images = [];
    this.y = TOP;
  }

  skip(height: number): void {
    if (this.y > TOP) this.y += height;
  }

  moveTo(y: number): void {
    this.y = y;
  }

  /** Starts a new page unless this much still fits. */
  async keep(height: number): Promise<void> {
    if (this.y > TOP && this.y + height > BOTTOM) await this.endPage();
  }

  async endPage(numbered = true): Promise<void> {
    this.number++;
    if (numbered) this.put(`${this.number}`, { ...SMALL, centered: true }, PIXELS.height - 100);
    await this.pdf.addPage(this.canvas, this.lines, this.images);
    this.clear();
  }

  async write(text: string, style: Style): Promise<void> {
    if (!text.trim()) return;
    this.setFont(style);
    const lines = breakLines(this.context, text, COLUMN);
    const rightToLeft = isRightToLeft(text);
    this.skip(style.before ?? 0);
    for (const line of lines) {
      await this.keep(style.line);
      this.y += style.line;
      if (line) this.put(line, style, this.y - style.line * 0.28, rightToLeft);
    }
  }

  private setFont({ font, size }: Style): void {
    this.context.font = font.includes("{}") ? font.replace("{}", `${size}px`) : `${size}px ${font}`;
  }

  private put(line: string, style: Style, baseline: number, rightToLeft = false): void {
    this.setFont(style);
    this.context.fillStyle = style.gray ? "#666" : "#000";
    const width = this.context.measureText(line).width;
    const left = style.centered ? (PIXELS.width - width) / 2 : rightToLeft ? LEFT + COLUMN - width : LEFT;
    drawLine(this.context, line, left, width, baseline, rightToLeft);
    this.lines.push({
      text: line,
      x: left * POINT,
      y: PAPER.height - baseline * POINT,
      width: width * POINT,
      height: style.size * POINT,
    });
  }

  async picture(image: HTMLImageElement, size: number, round = false): Promise<void> {
    await this.keep(size + 40);
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = Math.min(800, size);
    const context = canvas.getContext("2d")!;
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.width);
    if (round) drawRound(context, image, 0, 0, canvas.width);
    else drawCovering(context, image, 0, 0, canvas.width, canvas.width);
    this.y += 24;
    this.images.push({
      jpeg: await toJpeg(canvas, 0.85),
      pixels: [canvas.width, canvas.width],
      x: ((PIXELS.width - size) / 2) * POINT,
      y: PAPER.height - (this.y + size) * POINT,
      width: size * POINT,
      height: size * POINT,
    });
    this.y += size + 16;
  }

  finish(title: string): Blob {
    return this.pdf.finish(title);
  }
}

const day = (time: number) => new Date(time).toLocaleDateString(undefined, { dateStyle: "long" });

export async function buildBook(progress: (text: string) => void): Promise<{ file: File; summary: string }> {
  progress("Collecting your dreams…");
  const dreams = (await api.listAllDreams()).reverse();
  if (dreams.length === 0) throw new Error("There are no dreams yet.");
  const { recaps } = await api.readPatterns(Date.now());
  const book = new Book();
  const { name, pictureUrl } = currentProfile();

  // The cover
  const [first, last] = [day(dreams[0]!.recordedAt), day(dreams.at(-1)!.recordedAt)];
  book.moveTo(420);
  await book.picture(await loadImage(pictureUrl), 360, true);
  await book.write(name ? `Dreams of ${name}` : "Dreams", { ...MONTH, centered: true, before: 60 });
  await book.write(first === last ? first : `${first} – ${last}`, { ...SMALL, centered: true, before: 16 });
  await book.endPage(false);

  let month = "";
  const endMonth = async () => {
    const recap = recaps.find((recap) => recap.month === month);
    if (!recap) return;
    await book.keep(4 * TEXT.line);
    await book.write("Looking back", { ...SMALL, before: 70 });
    await book.write(recap.text, { ...TEXT, font: `italic {} ${SERIF}` });
  };
  for (const [index, dream] of dreams.entries()) {
    progress(`Dream ${index + 1} of ${dreams.length}…`);
    const date = new Date(dream.recordedAt);
    if (isoDay(date).slice(0, 7) !== month) {
      await endMonth();
      if (month) await book.endPage();
      month = isoDay(date).slice(0, 7);
      await book.write(date.toLocaleDateString(undefined, { month: "long", year: "numeric" }), MONTH);
    }
    await writeDream(book, dream);
  }
  await endMonth();
  await book.endPage();

  const file = new File([book.finish(name ? `Dreams of ${name}` : "Dreams")], `dreams-${isoDay(new Date())}.pdf`, { type: "application/pdf" });
  return { file, summary: `${dreams.length} ${dreams.length === 1 ? "dream" : "dreams"}, ${formatSize(file.size)}.` };
}

async function writeDream(book: Book, dream: Dream): Promise<void> {
  // The title never stands alone at the end of a page.
  await book.keep(90 + SMALL.line + TITLE.line + (dream.pictureBytes ? PICTURE + 40 : 3 * TEXT.line));
  book.skip(90);
  await book.write(`${formatDate(dream.recordedAt)}${dream.starred ? " · ★" : ""}${dream.lucid ? " · lucid" : ""}`, SMALL);
  await book.write(dream.title ?? "Untitled dream", TITLE);
  if (dream.pictureBytes) await book.picture(await loadImage(await api.downloadPicture(dream.id)), PICTURE);
  await book.write(dream.transcript || "(no text)", TEXT);
  await book.write(dream.labels.map(({ name }) => name).join(" · "), { ...SMALL, before: 12 });
}
