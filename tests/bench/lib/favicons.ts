/**
 * Small solid-colour PNG icons as `data:` URLs, for the favicons of the benchmark's test pages. A `data:` URL makes no
 * network request. Builds the PNG bytes by hand (signature, IHDR, IDAT, IEND; https://www.w3.org/TR/png/).
 */
import { crc32, deflateSync } from 'node:zlib';

function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, checksum]);
}

/** A 16 x 16 pixel PNG of one colour, as a `data:` URL. */
export function solidPng(red: number, green: number, blue: number): string {
  const size = 16;
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.writeUInt8(8, 8); // bit depth
  header.writeUInt8(2, 9); // colour type 2: RGB
  const row = Buffer.concat([
    Buffer.from([0]),
    Buffer.from(Array.from({ length: size }, () => [red, green, blue]).flat()),
  ]);
  const pixels = deflateSync(Buffer.concat(Array.from({ length: size }, () => row)));
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', pixels),
    chunk('IEND', Buffer.alloc(0)),
  ]);
  return `data:image/png;base64,${png.toString('base64')}`;
}

/** Twelve different icons, used in turn by the seeded tabs. */
export const FAVICONS: string[] = Array.from({ length: 12 }, (_, i) =>
  solidPng((i * 61) % 256, (i * 113 + 40) % 256, (i * 29 + 90) % 256),
);
