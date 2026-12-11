/**
 * A web server on 127.0.0.1 inside the test process, for tabs with an ordinary web address (`http://`), which the file
 * fixtures of seedMany.ts are not: TabList treats a `file:` address differently when it asks for a favicon
 * (src/js/lib/Favicons.ts). Serves one small page per number and its icons; counts what Chrome fetched. No request leaves
 * the machine. Does not create tabs and does not change icons (see scenarios.ts).
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { solidPng } from './favicons';

/**
 * The colour of version `version` of the icon of page `n`, as red, green and blue: both numbers are in it, so a decoded
 * pixel says which site and which version a row shows (the favicon case reads the centre pixel of every row).
 */
export function iconColor(n: number, version: number): [number, number, number] {
  return [(n * 37 + version * 71) % 256, (n * 53 + version * 29) % 256, 120];
}

/** A running server. */
export interface FaviconServer {
  /** `http://127.0.0.1:<port>/`, the prefix every request of the benchmark's pages to this server starts with. */
  origin: string;
  /** The address of page number `n`. */
  pageUrl(n: number): string;
  /** The address of icon version `version` of page `n`. */
  iconPath(n: number, version: number): string;
  /** Icon files fetched by Chrome so far. */
  iconFetches(): number;
  close(): Promise<void>;
}

/** Starts the server on a free port. https://nodejs.org/api/http.html#httpcreateserveroptions-requestlistener */
export async function startFaviconServer(): Promise<FaviconServer> {
  let fetches = 0;
  const server: Server = createServer((request, response) => {
    const url = request.url ?? '';
    const page = /^\/page\/(\d+)$/.exec(url);
    const icon = /^\/icon\/(\d+)-(\d+)\.png/.exec(url);
    if (page) {
      response.setHeader('content-type', 'text/html; charset=utf-8');
      response.end(
        `<!doctype html><meta charset="utf-8"><title>Web page ${page[1]}</title><link rel="icon" href="/icon/${page[1]}-0.png">`,
      );
    } else if (icon) {
      fetches++;
      const n = Number(icon[1]);
      const version = Number(icon[2]);
      response.setHeader('content-type', 'image/png');
      response.end(Buffer.from(solidPng(...iconColor(n, version)).split(',')[1] as string, 'base64'));
    } else {
      response.statusCode = 404;
      response.end();
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  return {
    origin,
    pageUrl: (n) => `${origin}page/${n}`,
    iconPath: (n, version) => `/icon/${n}-${version}.png`,
    iconFetches: () => fetches,
    close: () =>
      new Promise((resolve, reject) => {
        server.closeAllConnections();
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}
