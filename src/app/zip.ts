// Writes a zip file without compressing: recordings are compressed already.

const TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let bit = 0; bit < 8; bit++) n = n & 1 ? (n >>> 1) ^ 0xedb88320 : n >>> 1;
  return n;
});

function crc32(bytes: Uint8Array): number {
  let crc = ~0;
  for (const byte of bytes) crc = (crc >>> 8) ^ TABLE[(crc ^ byte) & 0xff]!;
  return ~crc >>> 0;
}

/** Little-endian numbers of 2 or 4 bytes. */
function pack(...numbers: [value: number, bytes: 2 | 4][]): Uint8Array<ArrayBuffer> {
  const view = new DataView(new ArrayBuffer(numbers.reduce((sum, [, bytes]) => sum + bytes, 0)));
  let offset = 0;
  for (const [value, bytes] of numbers) {
    if (bytes === 2) view.setUint16(offset, value, true);
    else view.setUint32(offset, value, true);
    offset += bytes;
  }
  return new Uint8Array(view.buffer);
}

export class Zip {
  private readonly content: BlobPart[] = [];
  private readonly directory: BlobPart[] = [];
  private offset = 0;
  private directorySize = 0;
  private count = 0;

  async add(name: string, file: Blob, modified: Date): Promise<void> {
    const path = new TextEncoder().encode(name);
    const crc = crc32(new Uint8Array(await file.arrayBuffer()));
    const time = (modified.getHours() << 11) | (modified.getMinutes() << 5) | (modified.getSeconds() >> 1);
    const date = ((modified.getFullYear() - 1980) << 9) | ((modified.getMonth() + 1) << 5) | modified.getDate();
    const shared: [number, 2 | 4][] = [
      [20, 2], [0x0800, 2], [0, 2], // version, names are UTF-8, not compressed
      [time, 2], [date, 2], [crc, 4], [file.size, 4], [file.size, 4], [path.length, 2], [0, 2],
    ];
    const header = pack([0x04034b50, 4], ...shared);
    const entry = pack([0x02014b50, 4], [20, 2], ...shared, [0, 2], [0, 2], [0, 2], [0, 4], [this.offset, 4]);

    this.content.push(header, path, file);
    this.directory.push(entry, path);
    this.offset += header.length + path.length + file.size;
    this.directorySize += entry.length + path.length;
    this.count++;
  }

  finish(): Blob {
    const end = pack(
      [0x06054b50, 4], [0, 2], [0, 2], [this.count, 2], [this.count, 2],
      [this.directorySize, 4], [this.offset, 4], [0, 2],
    );
    return new Blob([...this.content, ...this.directory, end], { type: "application/zip" });
  }
}
