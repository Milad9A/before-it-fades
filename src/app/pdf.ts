// Writes a PDF. Each page is drawn by the phone, so every language and every font works, with the same words
// invisibly on top, so the text can be searched and copied.

/** A place on the page in PDF points, from the lower left corner. */
export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PdfImage extends Box {
  jpeg: Blob;
  pixels: [width: number, height: number];
}

/** One line of text. `y` is its baseline, and `height` the size of its letters. */
export interface PdfLine extends Box {
  text: string;
}

const hex = (text: string) => Array.from({ length: text.length }, (_, i) => text.charCodeAt(i).toString(16).padStart(4, "0")).join("");
const round = (number: number) => Number(number.toFixed(2));

export class Pdf {
  private readonly content: BlobPart[] = ["%PDF-1.7\n%\u00e2\u00e3\u00cf\u00d3\n"];
  private size = new Blob(this.content).size;
  private readonly offsets: number[] = [];
  private readonly pages: number[] = [];
  /** Known from the start, because every page refers to it. */
  private readonly tree = this.reserve();
  private readonly font = this.reserve();

  constructor(private readonly width: number, private readonly height: number) {
    // Letters are named by their Unicode number, so the table that says what they mean maps each one to itself.
    const ranges = Array.from({ length: 256 }, (_, high) => high.toString(16).padStart(2, "0")).map((high) => `<${high}00><${high}ff><${high}00>`);
    const table = [0, 100, 200].map((from) => ranges.slice(from, from + 100)).map((part) => `${part.length} beginbfrange\n${part.join("\n")}\nendbfrange`);
    const meaning = this.write(
      this.reserve(),
      "",
      `/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /Same def /CMapType 2 def
1 begincodespacerange <0000><ffff> endcodespacerange
${table.join("\n")}
endcmap end end`,
    );
    const descriptor = this.write(
      this.reserve(),
      "/Type /FontDescriptor /FontName /Invisible /Flags 4 /FontBBox [0 -200 1000 800] /ItalicAngle 0 /Ascent 800 /Descent -200 /CapHeight 700 /StemV 80",
    );
    const letters = this.write(
      this.reserve(),
      `/Type /Font /Subtype /CIDFontType2 /BaseFont /Invisible /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor ${descriptor} 0 R /DW 500`,
    );
    this.write(
      this.font,
      `/Type /Font /Subtype /Type0 /BaseFont /Invisible /Encoding /Identity-H /DescendantFonts [${letters} 0 R] /ToUnicode ${meaning} 0 R`,
    );
  }

  private reserve(): number {
    return this.offsets.push(0);
  }

  private append(part: string | Blob): void {
    const blob = new Blob([part]);
    this.content.push(blob);
    this.size += blob.size;
  }

  private write(id: number, entries: string, stream?: string | Blob): number {
    this.offsets[id - 1] = this.size;
    if (stream === undefined) this.append(`${id} 0 obj\n<< ${entries} >>\nendobj\n`);
    else {
      const data = new Blob([stream]);
      this.append(`${id} 0 obj\n<< ${entries} /Length ${data.size} >>\nstream\n`);
      this.append(data);
      this.append("\nendstream\nendobj\n");
    }
    return id;
  }

  /** The canvas holds the page in shades of gray. The images are put on top in color. */
  async addPage(canvas: HTMLCanvasElement, lines: PdfLine[], images: PdfImage[]): Promise<void> {
    const paper = this.write(
      this.reserve(),
      `/Type /XObject /Subtype /Image /Width ${canvas.width} /Height ${canvas.height} /ColorSpace /DeviceGray /BitsPerComponent 4 /Filter /FlateDecode`,
      await packGray(canvas),
    );
    const pictures = images.map(({ jpeg, pixels: [width, height] }) =>
      this.write(
        this.reserve(),
        `/Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode`,
        jpeg,
      ),
    );
    const place = (name: string, { x, y, width, height }: Box) => `q ${[width, 0, 0, height, x, y].map(round).join(" ")} cm /${name} Do Q`;
    const words = lines.map(({ text, x, y, width, height }) => {
      const plain = text.replace(/[\u{10000}-\u{10ffff}]/gu, " "); // emoji don't fit into two bytes
      const stretch = (100 * width) / (plain.length * height * 0.5);
      return `/F ${round(height)} Tf ${round(stretch)} Tz 1 0 0 1 ${round(x)} ${round(y)} Tm <${hex(plain)}> Tj`;
    });
    const content = this.write(
      this.reserve(),
      "",
      [
        place("Paper", { x: 0, y: 0, width: this.width, height: this.height }),
        ...images.map((image, index) => place(`Picture${index}`, image)),
        `BT 3 Tr\n${words.join("\n")}\nET`,
      ].join("\n"),
    );
    const names = [`/Paper ${paper} 0 R`, ...pictures.map((id, index) => `/Picture${index} ${id} 0 R`)].join(" ");
    this.pages.push(
      this.write(
        this.reserve(),
        `/Type /Page /Parent ${this.tree} 0 R /MediaBox [0 0 ${this.width} ${this.height}] /Contents ${content} 0 R /Resources << /Font << /F ${this.font} 0 R >> /XObject << ${names} >> >>`,
      ),
    );
  }

  finish(title: string): Blob {
    this.write(this.tree, `/Type /Pages /Count ${this.pages.length} /Kids [${this.pages.map((id) => `${id} 0 R`).join(" ")}]`);
    const catalog = this.write(this.reserve(), `/Type /Catalog /Pages ${this.tree} 0 R`);
    const info = this.write(this.reserve(), `/Title <feff${hex(title)}> /Creator (Before It Fades)`);
    const start = this.size;
    const rows = this.offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("");
    this.append(`xref\n0 ${this.offsets.length + 1}\n0000000000 65535 f \n${rows}`);
    this.append(`trailer\n<< /Size ${this.offsets.length + 1} /Root ${catalog} 0 R /Info ${info} 0 R >>\nstartxref\n${start}\n%%EOF\n`);
    return new Blob(this.content, { type: "application/pdf" });
  }
}

/** 16 shades of gray are enough for text, and make the file much smaller. */
function packGray(canvas: HTMLCanvasElement): Promise<Blob> {
  const { width, height } = canvas;
  const { data } = canvas.getContext("2d")!.getImageData(0, 0, width, height);
  const packed = new Uint8Array((width / 2) * height);
  // The text is gray already, but emoji have colors.
  const gray = (at: number) => (77 * data[at]! + 150 * data[at + 1]! + 29 * data[at + 2]!) >> 12;
  for (let to = 0, from = 0; to < packed.length; to++, from += 8) packed[to] = (gray(from) << 4) | gray(from + 4);
  return new Response(new Blob([packed]).stream().pipeThrough(new CompressionStream("deflate"))).blob();
}
