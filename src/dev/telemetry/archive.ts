const TAR_BLOCK = 512;

interface ArchiveFile {
  name: string;
  data: Blob;
}

const octal = (value: number, digits: number): string => value.toString(8).padStart(digits, '0');

/** One ustar header. Names are short ASCII paths. */
function tarHeader(name: string, size: number): Uint8Array<ArrayBuffer> {
  const header = new Uint8Array(TAR_BLOCK);
  const put = (offset: number, text: string): void => {
    header.set(new TextEncoder().encode(text), offset);
  };
  put(0, name);
  put(100, '0000644\0');
  put(108, '0000000\0');
  put(116, '0000000\0');
  put(124, `${octal(size, 11)}\0`);
  put(136, `${octal(Math.floor(Date.now() / 1000), 11)}\0`);
  put(148, '        '); // The checksum counts its own field as spaces.
  put(156, '0');
  put(257, 'ustar\x0000');
  let sum = 0;
  for (const byte of header) sum += byte;
  put(148, `${octal(sum, 6)}\0 `);
  return header;
}

/** Pack files into a gzipped tar that the system `tar` can extract. */
export function packTgz(files: readonly ArchiveFile[]): Promise<Blob> {
  const parts: BlobPart[] = [];
  for (const { name, data } of files) {
    const padding = (TAR_BLOCK - (data.size % TAR_BLOCK)) % TAR_BLOCK;
    parts.push(tarHeader(name, data.size), data, new Uint8Array(padding));
  }
  parts.push(new Uint8Array(TAR_BLOCK * 2));
  const stream = new Blob(parts).stream().pipeThrough(new CompressionStream('gzip'));
  return new Response(stream, { headers: { 'Content-Type': 'application/gzip' } }).blob();
}
