// Text on a canvas, for the card and the PDF: any language, with line breaks.

export const SERIF = 'ui-serif, "New York", Georgia, serif';
export const SANS = "ui-rounded, -apple-system, system-ui, sans-serif";

const characters = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** Breaks a text into lines that fit the width, in the font that is set. */
export function breakLines(context: CanvasRenderingContext2D, text: string, width: number): string[] {
  const fits = (line: string) => context.measureText(line).width <= width;
  const lines: string[] = [];
  for (const paragraph of text.trim().split(/\s*\n\s*/)) {
    let line = "";
    for (const word of paragraph.split(/\s+/)) {
      const longer = line ? `${line} ${word}` : word;
      if (fits(longer)) {
        line = longer;
        continue;
      }
      if (line) lines.push(line);
      line = word;
      if (fits(word)) continue;
      // Too long for a line, or a language that is written without spaces.
      line = "";
      for (const { segment } of characters.segment(word)) {
        if (line && !fits(line + segment)) {
          lines.push(line);
          line = "";
        }
        line += segment;
      }
    }
    lines.push(line);
  }
  return lines;
}

/** Whether the first letter belongs to a language that is written from right to left. */
export const isRightToLeft = (text: string) =>
  /^\P{L}*[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}]/u.test(text);

/** Draws one line. `left` and `width` are the column that it belongs to. */
export function drawLine(context: CanvasRenderingContext2D, line: string, left: number, width: number, y: number, rightToLeft: boolean): void {
  context.direction = rightToLeft ? "rtl" : "ltr";
  context.textAlign = "start";
  context.fillText(line, rightToLeft ? left + width : left, y);
}

export async function loadImage(source: string | Blob): Promise<HTMLImageElement> {
  const image = new Image();
  image.src = typeof source === "string" ? source : URL.createObjectURL(source);
  try {
    await image.decode();
    return image;
  } finally {
    if (typeof source !== "string") URL.revokeObjectURL(image.src);
  }
}

/** Draws the middle of an image so that it fills the area. */
export function drawCovering(context: CanvasRenderingContext2D, image: HTMLImageElement, x: number, y: number, width: number, height: number): void {
  // The animals are drawings without a size of their own, and square.
  const [ownWidth, ownHeight] = [image.naturalWidth || width, image.naturalHeight || height];
  const scale = Math.max(width / ownWidth, height / ownHeight);
  context.save();
  context.beginPath();
  context.rect(x, y, width, height);
  context.clip();
  context.drawImage(image, x + (width - ownWidth * scale) / 2, y + (height - ownHeight * scale) / 2, ownWidth * scale, ownHeight * scale);
  context.restore();
}

export function drawRound(context: CanvasRenderingContext2D, image: HTMLImageElement, x: number, y: number, size: number): void {
  context.save();
  context.beginPath();
  context.arc(x + size / 2, y + size / 2, size / 2, 0, 2 * Math.PI);
  context.clip();
  drawCovering(context, image, x, y, size, size);
  context.restore();
}

export async function toJpeg(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
  if (!blob) throw new Error("The phone couldn’t draw this.");
  return blob;
}
