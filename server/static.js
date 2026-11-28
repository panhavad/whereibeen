import { createReadStream, readFileSync, statSync } from 'node:fs';
import { extname, join, normalize, sep } from 'node:path';
import { gzipSync } from 'node:zlib';

export const CSP = [
  "default-src 'self'",
  "script-src 'self' https://accounts.google.com/gsi/client",
  "style-src 'self' 'unsafe-inline' https://accounts.google.com/gsi/style",
  "img-src 'self' data: blob: https://*.googleusercontent.com",
  "font-src 'self' data:",
  "connect-src 'self' https://accounts.google.com https://www.googleapis.com https://gmail.googleapis.com https://oauth2.googleapis.com",
  'frame-src https://accounts.google.com',
  "worker-src 'self' blob:",
  "manifest-src 'self'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "object-src 'none'",
].join('; ');

export const SECURITY_HEADERS = {
  'Content-Security-Policy': CSP,
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'geolocation=(self), camera=(), microphone=(), payment=()',
  // Google Identity Services opens a consent pop-up that must be able to message this window.
  'Cross-Origin-Opener-Policy': 'same-origin-allow-popups',
};

export function applySecurityHeaders(res) {
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
}

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};
const COMPRESSIBLE = new Set(['.html', '.js', '.mjs', '.css', '.json', '.webmanifest', '.svg', '.txt']);

const NO_STORE = 'no-cache, no-store, must-revalidate';

/**
 * Cache policy: the HTML entry point, service worker and version metadata are never stored, so
 * a new deployment is picked up on the next request; hashed assets are immutable; data and flag
 * files are revalidated every time.
 */
export function cacheControl(pathname) {
  if (pathname.startsWith('/assets/')) return 'public, max-age=31536000, immutable';
  if (/^\/(data|flags)\//.test(pathname)) return 'no-cache';
  if (/^\/(sw\.js|registerSW\.js|workbox-[^/]+\.js|manifest\.webmanifest|version\.json)$/.test(pathname)) return NO_STORE;
  if (pathname.endsWith('.html') || pathname === '/') return NO_STORE;
  return 'no-cache';
}

/** Serves the built app from `root` with SPA fallback to index.html. */
export function createStaticHandler(root) {
  const gzCache = new Map();
  const resolveFile = (pathname) => {
    const safe = normalize(decodeURIComponent(pathname)).replace(/^([/\\])+/, '');
    const full = join(root, safe);
    if (full !== root && !full.startsWith(root + sep)) return null;
    try {
      const st = statSync(full);
      if (st.isFile()) return { full, st };
      if (st.isDirectory()) {
        const index = join(full, 'index.html');
        const ist = statSync(index);
        if (ist.isFile()) return { full: index, st: ist };
      }
    } catch {
      /* not found */
    }
    return null;
  };

  return (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    let pathname = url.pathname;
    if (pathname === '/healthz') {
      res.setHeader('Content-Type', 'text/plain');
      res.setHeader('Cache-Control', 'no-store');
      return res.end('ok\n');
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.statusCode = 405;
      res.setHeader('Allow', 'GET, HEAD');
      return res.end();
    }
    let file = resolveFile(pathname);
    // Unknown paths fall back to the SPA shell; missing assets/data are real 404s.
    if (!file && !/^\/(assets|data|flags)\//.test(pathname) && !extname(pathname)) {
      pathname = '/index.html';
      file = resolveFile(pathname);
    }
    if (!file) {
      res.statusCode = 404;
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      return res.end('Not found\n');
    }

    const ext = extname(file.full).toLowerCase();
    res.setHeader('Content-Type', TYPES[ext] || 'application/octet-stream');
    res.setHeader('Cache-Control', cacheControl(file.full.endsWith('index.html') ? '/index.html' : pathname));
    const etag = `W/"${file.st.size.toString(16)}-${Math.floor(file.st.mtimeMs).toString(16)}"`;
    if (!res.getHeader('Cache-Control').includes('no-store')) {
      res.setHeader('ETag', etag);
      if (req.headers['if-none-match'] === etag) {
        res.statusCode = 304;
        return res.end();
      }
    }

    const wantsGzip = /\bgzip\b/.test(req.headers['accept-encoding'] || '') && COMPRESSIBLE.has(ext) && file.st.size > 1024;
    if (wantsGzip) {
      const key = `${file.full}|${file.st.mtimeMs}`;
      let gz = gzCache.get(key);
      if (!gz) {
        gz = gzipSync(readFileSync(file.full), { level: 6 });
        gzCache.set(key, gz);
      }
      res.setHeader('Content-Encoding', 'gzip');
      res.setHeader('Vary', 'Accept-Encoding');
      res.setHeader('Content-Length', gz.length);
      return res.end(req.method === 'HEAD' ? undefined : gz);
    }
    res.setHeader('Content-Length', file.st.size);
    if (req.method === 'HEAD') return res.end();
    createReadStream(file.full).pipe(res);
  };
}
